use std::sync::atomic::Ordering;

use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::error::AppResult;
use crate::state::{lock, AppState};
use crate::{in_background, lifecycle, notes};

const TRAY_ID: &str = "main";
const RECENT_PREFIX: &str = "recent:";
const RECENT_COUNT: usize = 8;

fn menu_label(title: &str) -> String {
    let short: String = title.chars().take(24).collect();
    let ellipsis = if title.chars().count() > 24 { "…" } else { "" };
    // 메뉴에서 &는 다음 글자를 단축 문자로 만든다.
    format!("{short}{ellipsis}").replace('&', "&&")
}

fn build_menu(app: &AppHandle) -> AppResult<Menu<Wry>> {
    let state = app.state::<AppState>();
    let settings = state.store.settings()?;
    let recent = state.store.list_memos("", false, RECENT_COUNT)?;
    let item = |id: &str, text: String| MenuItemBuilder::with_id(id, text).build(app);

    let mut recent_menu = SubmenuBuilder::new(app, "최근 메모");
    if recent.is_empty() {
        recent_menu = recent_menu.item(&MenuItemBuilder::with_id("none", "아직 메모가 없습니다").enabled(false).build(app)?);
    }
    for memo in &recent {
        recent_menu = recent_menu.item(&item(&format!("{RECENT_PREFIX}{}", memo.id), menu_label(&memo.title))?);
    }

    let mut menu = MenuBuilder::new(app)
        .item(&item("new", format!("새 메모\t{}", settings.shortcut_new))?)
        .item(&item("list", format!("메모 목록\t{}", settings.shortcut_list))?)
        .item(&recent_menu.build()?)
        .separator()
        .item(&item("toggle", format!("전체 표시/숨김\t{}", settings.shortcut_toggle))?)
        .separator()
        .item(&MenuItemBuilder::with_id("transfer", "파일 교환 (준비 중)").enabled(false).build(app)?);
    if !lock(&state.shortcut_errors).is_empty() {
        menu = menu.item(&item("settings-shortcut", "단축키를 쓸 수 없음 - 설정에서 변경".into())?);
    }
    Ok(menu.item(&item("settings", "설정".into())?).separator().item(&item("quit", "완전 종료".into())?).build()?)
}

fn on_menu(app: &AppHandle, id: &str) {
    let id = id.to_string();
    in_background(app, move |app| match id.as_str() {
        "new" => notes::new_note(app),
        "list" => notes::open_list(app),
        "toggle" => notes::toggle_all(app),
        "settings" | "settings-shortcut" => notes::open_settings(app),
        "quit" => {
            lifecycle::quit(app);
            Ok(())
        }
        other => match other.strip_prefix(RECENT_PREFIX) {
            Some(memo) => notes::open_note(app, memo, true),
            None => Ok(()),
        },
    });
}

pub fn create(app: &AppHandle) -> AppResult<()> {
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("누니 모아")
        .menu(&build_menu(app)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                in_background(tray.app_handle(), notes::activate);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

pub fn mark_dirty(app: &AppHandle) {
    app.state::<AppState>().tray_dirty.store(true, Ordering::Relaxed);
}

pub fn refresh_if_dirty(app: &AppHandle) {
    if !app.state::<AppState>().tray_dirty.swap(false, Ordering::Relaxed) {
        return;
    }
    if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY_ID), build_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn shortens_and_escapes_titles() {
        assert_eq!(super::menu_label("A&B"), "A&&B");
        assert_eq!(super::menu_label(&"가".repeat(30)), format!("{}…", "가".repeat(24)));
    }
}
