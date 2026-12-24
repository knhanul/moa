//! 화면이 부르는 명령. 주 스레드를 막지 않도록 모두 비동기로 실행한다.

use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};
use crate::files;
use crate::model::*;
use crate::state::{lock, AppState, ShortcutError};
use crate::store::now;
use crate::{lifecycle, notes, shortcuts, tray};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInit {
    memo: Option<Memo>,
    draft: Option<Draft>,
    view: NoteView,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    settings: Settings,
    autostart: bool,
    shortcut_errors: Vec<ShortcutError>,
    data_dir: PathBuf,
    version: String,
}

fn memos_changed(app: &AppHandle) {
    tray::mark_dirty(app);
    let _ = app.emit("memos-changed", ());
}

// ---------------------------------------------------------------- 포스트잇

#[tauri::command(async)]
pub fn note_init(state: State<'_, AppState>, id: String) -> AppResult<NoteInit> {
    let memo = state.store.load_memo(&id)?;
    if memo.is_some() {
        state.store.mark_viewed(&id)?;
    }
    let view = lock(&state.notes).get(&id).cloned().unwrap_or_default();
    Ok(NoteInit { memo, draft: state.store.draft(&id)?, view })
}

#[tauri::command(async)]
pub fn save_memo(app: AppHandle, state: State<'_, AppState>, input: SaveInput) -> AppResult<Memo> {
    let memo = state.store.save_memo(&input)?;
    if input.revision.is_none() {
        // 빈 포스트잇일 때는 남기지 않은 배치를 이제 기록한다.
        let view = lock(&state.notes).get(&memo.id).cloned();
        if let Some(view) = view {
            state.store.put_note_view(&memo.id, &view)?;
        }
    }
    if let Some(window) = app.get_webview_window(&notes::label(&memo.id)) {
        if window.title().is_ok_and(|t| t != memo.title) {
            let _ = window.set_title(&memo.title);
        }
    }
    memos_changed(&app);
    Ok(memo)
}

#[tauri::command(async)]
pub fn save_draft(state: State<'_, AppState>, memo_id: String, payload: MemoPayload, base_revision: Option<i64>) -> AppResult<()> {
    state.store.put_draft(&Draft { memo_id, payload, base_revision, updated_at: now() })
}

#[tauri::command(async)]
pub fn delete_draft(state: State<'_, AppState>, memo_id: String) -> AppResult<()> {
    state.store.delete_draft(&memo_id)
}

#[tauri::command(async)]
pub fn search_tags(state: State<'_, AppState>, query: String) -> AppResult<Vec<TagCandidate>> {
    state.store.search_tags(&query)
}

#[tauri::command(async)]
pub fn update_note_view(app: AppHandle, id: String, patch: NoteViewPatch) -> AppResult<NoteView> {
    notes::update_view(&app, &id, |view| view.apply(&patch))
}

#[tauri::command(async)]
pub fn new_note(app: AppHandle) -> AppResult<()> {
    notes::new_note(&app)
}

#[tauri::command(async)]
pub fn open_note(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    match state.store.load_memo(&id)? {
        Some(memo) if memo.trashed_at.is_none() => {}
        Some(_) => return Err(AppError::bad_request("TRASHED", "휴지통에 있는 메모입니다. 먼저 복원해 주세요.")),
        None => return Err(AppError::not_found("메모를 찾을 수 없습니다.")),
    }
    notes::open_note(&app, &id, true)?;
    memos_changed(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn close_note(app: AppHandle, id: String) -> AppResult<()> {
    notes::close_note(&app, &id)
}

#[tauri::command(async)]
pub fn minimize_note(window: WebviewWindow) -> AppResult<()> {
    Ok(window.minimize()?)
}

/// 화면이 저장을 마친 뒤 부른다.
#[tauri::command(async)]
pub fn flush_done(window: WebviewWindow, state: State<'_, AppState>, token: u64, ok: bool) {
    state.flushes.finish(token, window.label(), ok);
}

// ---------------------------------------------------------------- 첨부

/// 본문은 파일 내용 그대로 받고 이름과 형식은 헤더로 받는다. Base64로 바꾸지 않는다.
#[tauri::command(async)]
pub fn upload_attachment(state: State<'_, AppState>, request: Request<'_>) -> AppResult<Attachment> {
    let header = |name: &str| {
        let raw = request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or("");
        percent_decode(raw)
    };
    let (filename, mime) = (header("x-filename"), header("x-mime"));
    match request.body() {
        InvokeBody::Raw(bytes) => state.store.add_attachment(&filename, &mime, bytes),
        // 웹뷰가 기본 통로를 쓰지 못하면 숫자 배열로 온다.
        InvokeBody::Json(value) => {
            let bytes: Vec<u8> = serde_json::from_value(value.clone())
                .map_err(|_| AppError::bad_request("BAD_FILE", "파일 내용을 읽지 못했습니다."))?;
            state.store.add_attachment(&filename, &mime, &bytes)
        }
    }
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| raw.get(i + 1..i + 3)).flatten();
        match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(b) => {
                out.push(b);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn find_attachment(state: &AppState, id: &str) -> AppResult<Attachment> {
    state.store.attachment(id)?.ok_or_else(|| AppError::not_found("첨부파일을 찾을 수 없습니다."))
}

fn save_attachment_as(app: &AppHandle, state: &AppState, att: &Attachment) -> AppResult<()> {
    let Some(target) = app.dialog().file().set_file_name(&att.original_filename).blocking_save_file() else {
        return Ok(());
    };
    let target = target.into_path().map_err(AppError::internal)?;
    fs::copy(state.store.attachment_path(&att.storage_key), target)?;
    Ok(())
}

/// 문서와 사진은 연결된 프로그램으로 열고, 그 밖의 형식은 저장할 곳을 묻는다.
#[tauri::command(async)]
pub fn open_attachment(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    let att = find_attachment(&state, &id)?;
    if !files::is_openable(&att.original_filename) {
        return save_attachment_as(&app, &state, &att);
    }
    // 원본 대신 사본을 연다. 고친 내용은 메모에 반영되지 않으므로 읽기 전용으로 둔다.
    let copy = state.store.root().join("tmp").join("open").join(&att.id).join(&att.original_filename);
    if !copy.exists() {
        fs::create_dir_all(copy.parent().unwrap())?;
        fs::copy(state.store.attachment_path(&att.storage_key), &copy)?;
        let mut permissions = fs::metadata(&copy)?.permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&copy, permissions)?;
    }
    app.opener().open_path(copy.to_string_lossy(), None::<&str>).map_err(AppError::internal)
}

/// 사용자가 누른 링크만 기본 브라우저로 연다. 앱 안에서는 열지 않는다.
#[tauri::command(async)]
pub fn open_link(app: AppHandle, url: String) -> AppResult<()> {
    let allowed = tauri::Url::parse(&url).is_ok_and(|u| matches!(u.scheme(), "http" | "https" | "mailto"));
    if !allowed {
        return Err(AppError::bad_request("BAD_LINK", "열 수 없는 주소입니다."));
    }
    app.opener().open_url(url, None::<&str>).map_err(AppError::internal)
}

// ---------------------------------------------------------------- 목록

#[tauri::command(async)]
pub fn list_memos(state: State<'_, AppState>, query: String, trashed: bool) -> AppResult<Vec<MemoListItem>> {
    state.store.list_memos(&query, trashed, 200)
}

#[tauri::command(async)]
pub fn trash_memo(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.store.trash_memo(&id)?;
    notes::close_note(&app, &id)?;
    memos_changed(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn restore_memo(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.store.restore_memo(&id)?;
    memos_changed(&app);
    Ok(())
}

#[tauri::command(async)]
pub fn show_list(app: AppHandle) -> AppResult<()> {
    notes::open_list(&app)
}

#[tauri::command(async)]
pub fn show_settings(app: AppHandle) -> AppResult<()> {
    notes::open_settings(&app)
}

#[tauri::command(async)]
pub fn toggle_notes(app: AppHandle) -> AppResult<()> {
    notes::toggle_all(&app)
}

#[tauri::command(async)]
pub fn quit_app(app: AppHandle) {
    lifecycle::quit(&app);
}

// ---------------------------------------------------------------- 설정

#[tauri::command(async)]
pub fn get_settings(app: AppHandle, state: State<'_, AppState>) -> AppResult<SettingsView> {
    let shortcut_errors = lock(&state.shortcut_errors).clone();
    Ok(SettingsView {
        settings: state.store.settings()?,
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        shortcut_errors,
        data_dir: state.store.root().to_path_buf(),
        version: app.package_info().version.to_string(),
    })
}

#[tauri::command(async)]
pub fn update_settings(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> AppResult<SettingsView> {
    shortcuts::validate(&settings)?;
    state.store.put_settings(&settings)?;
    shortcuts::register(&app, &settings);
    get_settings(app.clone(), state)
}

#[tauri::command(async)]
pub fn set_autostart(app: AppHandle, enabled: bool) -> AppResult<bool> {
    let manager = app.autolaunch();
    let result = if enabled { manager.enable() } else { manager.disable() };
    result.map_err(|e| AppError::internal(format!("시작 프로그램 설정을 바꾸지 못했습니다: {e}")))?;
    Ok(manager.is_enabled().unwrap_or(enabled))
}

#[tauri::command(async)]
pub fn open_data_dir(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    app.opener().open_path(state.store.root().to_string_lossy(), None::<&str>).map_err(AppError::internal)
}

/// 폴더를 고르지 않았으면 false. 옮겼으면 곧 앱이 다시 시작된다.
#[tauri::command(async)]
pub fn move_data_dir(app: AppHandle) -> AppResult<bool> {
    let Some(chosen) = app.dialog().file().set_title("메모를 저장할 폴더").blocking_pick_folder() else {
        return Ok(false);
    };
    lifecycle::move_data(&app, &chosen.into_path().map_err(AppError::internal)?)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_korean_filenames() {
        assert_eq!(super::percent_decode("%EC%BA%A1%EC%B2%98%201.png"), "캡처 1.png");
        assert_eq!(super::percent_decode("100%.txt"), "100%.txt");
        assert_eq!(super::percent_decode("%가"), "%가");
    }
}
