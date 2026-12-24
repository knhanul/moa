//! 포스트잇 창과 목록·설정 창의 생성, 배치, 숨김, 닫기.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent, Wry,
};

use crate::error::AppResult;
use crate::geometry::{place, Rect, Screen};
use crate::html::is_uuid;
use crate::model::{NoteView, MIN_NOTE_HEIGHT, MIN_NOTE_WIDTH};
use crate::state::{lock, AppState};

const PREFIX: &str = "note-";
pub const LIST: &str = "list";
pub const SETTINGS: &str = "settings";
/// 닫기 요청에 이만큼 답이 없으면 다음 닫기에서 강제로 닫는다.
const CLOSE_GRACE: Duration = Duration::from_secs(3);

/// WebView2가 스스로 만드는 통신(안전 검사, 구성요소 갱신, 사용 통계)을 끈다.
/// 모든 창이 같은 값을 써야 브라우저 프로세스를 함께 쓴다.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
--disable-background-networking --disable-component-update --disable-domain-reliability \
--disable-sync --no-pings";

pub fn label(memo_id: &str) -> String {
    format!("{PREFIX}{memo_id}")
}

pub fn memo_id(label: &str) -> Option<&str> {
    label.strip_prefix(PREFIX)
}

fn note_windows(app: &AppHandle) -> Vec<(String, WebviewWindow)> {
    app.webview_windows()
        .into_iter()
        .filter_map(|(label, w)| memo_id(&label).map(|id| (id.to_string(), w)))
        .collect()
}

fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => {
            let host = url.host_str().unwrap_or("");
            host == "tauri.localhost" || (cfg!(debug_assertions) && host == "localhost")
        }
        _ => false,
    }
}

fn window_builder<'a>(app: &'a AppHandle, label: &str, title: &str) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(title)
        .visible(false)
        .additional_browser_args(BROWSER_ARGS)
        .on_navigation(is_app_url)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        // 끄지 않으면 창이 파일 끌어 놓기를 가로채 편집기가 받지 못한다.
        .disable_drag_drop_handler()
}

pub fn screens(app: &AppHandle) -> Vec<Screen> {
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let mut screens: Vec<Screen> = Vec::new();
    for m in monitors {
        let work = m.work_area();
        let screen = Screen {
            name: m.name().cloned(),
            work: Rect {
                x: work.position.x,
                y: work.position.y,
                w: work.size.width as i32,
                h: work.size.height as i32,
            },
            scale: m.scale_factor(),
        };
        if primary.as_ref().is_some_and(|p| p.position() == m.position()) {
            screens.insert(0, screen);
        } else {
            screens.push(screen);
        }
    }
    screens
}

fn apply_rect(window: &WebviewWindow, rect: Rect) -> tauri::Result<()> {
    // 자리를 먼저 옮겨야 그 모니터의 배율이 적용된 다음에 크기가 정해진다.
    window.set_position(PhysicalPosition::new(rect.x, rect.y))?;
    window.set_size(PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32))
}

/// 포스트잇을 연다. 이미 열려 있으면 그 창을 앞으로 가져온다.
/// 윈도우에서는 창을 만드는 동안 이벤트 처리가 필요하므로 주 스레드에서 부르면 안 된다.
pub fn open_note(app: &AppHandle, id: &str, focus: bool) -> AppResult<()> {
    if !is_uuid(id) {
        return Err(crate::error::AppError::bad_request("BAD_ID", "잘못된 메모 ID입니다."));
    }
    let label = label(id);
    if let Some(window) = app.get_webview_window(&label) {
        if focus {
            window.unminimize()?;
            window.show()?;
            window.set_focus()?;
        }
        return Ok(());
    }
    let state = app.state::<AppState>();
    let mut view = state.store.note_view(id)?.unwrap_or_default();
    view.is_open = true;
    let nth = {
        let mut notes = lock(&state.notes);
        if notes.contains_key(id) {
            return Ok(()); // 다른 요청이 지금 만들고 있다.
        }
        notes.insert(id.to_string(), view.clone());
        notes.len() - 1
    };
    state.store.put_note_view(id, &view)?;
    let title = state.store.load_memo(id)?.map_or_else(|| "새 메모".to_string(), |m| m.title);

    let rect = place(&view, &screens(app), nth);

    let built = window_builder(app, &label, &title)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .maximizable(false)
        .inner_size(view.width, view.height)
        .min_inner_size(MIN_NOTE_WIDTH, MIN_NOTE_HEIGHT)
        .always_on_top(view.pinned)
        .focused(focus)
        .on_page_load(move |window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                // 보이기 전에 한 번, 보인 다음에 한 번 자리를 잡는다. 배율이 다른 모니터로 옮기면
                // 윈도우가 크기를 다시 계산하고, 리눅스 창 관리자는 처음 보일 때 자리를 바꾼다.
                let settle = || rect.map(|r| apply_rect(&window, r));
                let _ = settle();
                let _ = window.show();
                let _ = settle();
                if focus {
                    let _ = window.set_focus();
                }
            }
        })
        .build();
    let window = match built {
        Ok(window) => window,
        Err(err) => {
            lock(&state.notes).remove(id);
            return Err(err.into());
        }
    };
    let (app, id) = (app.clone(), id.to_string());
    window.on_window_event(move |event| on_note_event(&app, &id, event));
    Ok(())
}

fn on_note_event(app: &AppHandle, id: &str, event: &WindowEvent) {
    let state = app.state::<AppState>();
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            lock(&state.moved).insert(id.to_string());
        }
        WindowEvent::CloseRequested { api, .. } => {
            if state.quitting.load(Ordering::SeqCst) {
                return;
            }
            // Alt+F4나 작업 표시줄의 닫기. 저장을 마친 화면이 직접 close_note를 부른다.
            let mut requests = lock(&state.close_requests);
            if requests.get(id).is_some_and(|at| at.elapsed() > CLOSE_GRACE) {
                requests.remove(id);
                drop(requests);
                let (app, id) = (app.clone(), id.to_string());
                std::thread::spawn(move || forget_note(&app, &id));
                return;
            }
            requests.entry(id.to_string()).or_insert_with(Instant::now);
            api.prevent_close();
            let _ = app.emit_to(label(id), "close-request", ());
        }
        _ => {}
    }
}

/// 다음 실행 때 다시 열지 않도록 닫힌 것으로 기록한다.
fn forget_note(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    lock(&state.moved).remove(id);
    lock(&state.close_requests).remove(id);
    if let Some(mut view) = lock(&state.notes).remove(id) {
        view.is_open = false;
        let _ = state.store.put_note_view(id, &view);
    }
    state.flushes.window_closed(&label(id));
    let _ = app.emit("memos-changed", ());
}

pub fn close_note(app: &AppHandle, id: &str) -> AppResult<()> {
    let window = app.get_webview_window(&label(id));
    if let Some(window) = &window {
        remember_place(app, id, window);
    }
    forget_note(app, id);
    if let Some(window) = window {
        window.destroy()?;
    }
    Ok(())
}

pub fn new_note(app: &AppHandle) -> AppResult<()> {
    open_note(app, &uuid::Uuid::new_v4().to_string(), true)
}

fn remember_place(app: &AppHandle, id: &str, window: &WebviewWindow) {
    // 최소화된 창의 자리는 화면 밖 좌표로 나온다.
    if window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(position), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor())
    else {
        return;
    };
    let monitor = window.current_monitor().ok().flatten().and_then(|m| m.name().cloned());
    let state = app.state::<AppState>();
    let changed = {
        let mut notes = lock(&state.notes);
        let Some(view) = notes.get_mut(id) else { return };
        let before = view.clone();
        view.x = Some(position.x);
        view.y = Some(position.y);
        view.width = size.width as f64 / scale;
        view.height = size.height as f64 / scale;
        view.scale = scale;
        view.monitor = monitor;
        (before != *view).then(|| view.clone())
    };
    if let Some(view) = changed {
        let _ = state.store.put_note_view(id, &view);
    }
}

/// 움직인 포스트잇의 자리를 기록한다.
pub fn remember_moved(app: &AppHandle) {
    let moved: Vec<String> = lock(&app.state::<AppState>().moved).drain().collect();
    for id in moved {
        if let Some(window) = app.get_webview_window(&label(&id)) {
            remember_place(app, &id, &window);
        }
    }
}

/// 모니터를 빼거나 배율을 바꿔 잡을 수 없게 된 포스트잇을 화면 안으로 옮긴다.
pub fn rescue_offscreen(app: &AppHandle) {
    let screens = screens(app);
    for (id, window) in note_windows(app) {
        if window.is_minimized().unwrap_or(true) {
            continue;
        }
        remember_place(app, &id, &window);
        let Some(view) = lock(&app.state::<AppState>().notes).get(&id).cloned() else { continue };
        let Some(rect) = place(&view, &screens, 0) else { continue };
        if (Some(rect.x), Some(rect.y)) != (view.x, view.y) {
            let _ = apply_rect(&window, rect);
        }
    }
}

pub fn any_note_visible(app: &AppHandle) -> bool {
    note_windows(app).iter().any(|(_, w)| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
}

pub fn hide_all(app: &AppHandle) {
    for (_, window) in note_windows(app) {
        let _ = window.hide();
    }
}

/// 숨긴 포스트잇을 다시 보여 준다. 트레이로만 시작했다면 이때 처음 연다. 닫은 것은 열지 않는다.
pub fn show_all(app: &AppHandle) -> AppResult<()> {
    for (_, window) in note_windows(app) {
        let _ = window.show();
        let _ = window.unminimize();
    }
    for id in app.state::<AppState>().store.open_notes()? {
        open_note(app, &id, false)?;
    }
    if let Some((_, window)) = note_windows(app).first() {
        let _ = window.set_focus();
    }
    Ok(())
}

pub fn toggle_all(app: &AppHandle) -> AppResult<()> {
    if any_note_visible(app) {
        hide_all(app);
        return Ok(());
    }
    show_all(app)
}

/// 프로그램을 다시 실행했을 때: 있던 포스트잇을 보여 주고, 하나도 없으면 새 메모를 연다.
pub fn activate(app: &AppHandle) -> AppResult<()> {
    show_all(app)?;
    if note_windows(app).is_empty() {
        new_note(app)?;
    }
    Ok(())
}

/// 시작할 때 복원한다. 지난번에 저장하지 못한 초안이 있는 메모도 함께 열어 이어서 저장한다.
pub fn restore_at_start(app: &AppHandle, auto_started: bool) -> AppResult<()> {
    let store = &app.state::<AppState>().store;
    let settings = store.settings()?;
    if !settings.restore_notes {
        store.close_all_notes()?;
    }
    let drafts = store.draft_ids();
    for id in &drafts {
        open_note(app, id, false)?;
    }
    if auto_started && settings.start_in_tray {
        return Ok(());
    }
    for id in store.open_notes()? {
        open_note(app, &id, false)?;
    }
    if !auto_started && note_windows(app).is_empty() {
        new_note(app)?;
    }
    Ok(())
}

fn open_panel(app: &AppHandle, label: &str, title: &str, width: f64, height: f64) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(label) {
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }
    window_builder(app, label, title)
        .inner_size(width, height)
        .min_inner_size(360.0, 360.0)
        .center()
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let _ = window.show();
                let _ = window.set_focus();
            }
        })
        .build()?;
    Ok(())
}

pub fn open_list(app: &AppHandle) -> AppResult<()> {
    open_panel(app, LIST, "누니 모아 - 메모 목록", 460.0, 640.0)
}

pub fn open_settings(app: &AppHandle) -> AppResult<()> {
    open_panel(app, SETTINGS, "누니 모아 - 설정", 520.0, 640.0)
}

/// 열려 있는 모든 포스트잇에 저장을 요청하고 기다린다. 저장하지 못한 창의 메모 ID를 돌려준다.
pub fn flush_all(app: &AppHandle, timeout: Duration) -> Vec<String> {
    let labels: Vec<String> = note_windows(app).iter().map(|(id, _)| label(id)).collect();
    let state = app.state::<AppState>();
    let token = state.flushes.begin(labels.clone());
    for label in &labels {
        let _ = app.emit_to(label.as_str(), "flush-request", token);
    }
    let left = state.flushes.wait(token, timeout);
    left.iter().filter_map(|l| memo_id(l).map(String::from)).collect()
}

pub fn update_view(app: &AppHandle, id: &str, change: impl FnOnce(&mut NoteView)) -> AppResult<NoteView> {
    let state = app.state::<AppState>();
    let view = {
        let mut notes = lock(&state.notes);
        let view = notes.entry(id.to_string()).or_default();
        change(view);
        view.clone()
    };
    if let Some(window) = app.get_webview_window(&label(id)) {
        window.set_always_on_top(view.pinned)?;
    }
    state.store.put_note_view(id, &view)?;
    Ok(view)
}
