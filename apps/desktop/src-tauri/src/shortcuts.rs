use std::str::FromStr;

use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::error::{AppError, AppResult};
use crate::model::Settings;
use crate::state::{lock, AppState, ShortcutError};
use crate::{in_background, notes, tray};

type Action = fn(&AppHandle) -> AppResult<()>;

fn bindings(s: &Settings) -> [(&'static str, &str, Action); 3] {
    [
        ("shortcutNew", &s.shortcut_new, notes::new_note),
        ("shortcutList", &s.shortcut_list, notes::open_list),
        ("shortcutToggle", &s.shortcut_toggle, notes::toggle_all),
    ]
}

/// 저장하기 전에 확인한다. 빈 값은 그 단축키를 쓰지 않는다는 뜻이다.
pub fn validate(settings: &Settings) -> AppResult<()> {
    let mut seen: Vec<Shortcut> = Vec::new();
    for (_, raw, _) in bindings(settings) {
        if raw.is_empty() {
            continue;
        }
        let shortcut = Shortcut::from_str(raw)
            .map_err(|_| AppError::bad_request("BAD_SHORTCUT", format!("'{raw}'은(는) 단축키로 쓸 수 없습니다.")))?;
        if shortcut.mods.is_empty() {
            return Err(AppError::bad_request("BAD_SHORTCUT", "단축키에는 Ctrl, Alt, Shift 가운데 하나가 필요합니다."));
        }
        if seen.contains(&shortcut) {
            return Err(AppError::bad_request("BAD_SHORTCUT", format!("'{raw}'이(가) 두 곳에 쓰였습니다.")));
        }
        seen.push(shortcut);
    }
    Ok(())
}

/// 단축키를 다시 등록한다. 다른 프로그램이 쓰고 있어 실패한 것은 설정 화면과 트레이에 알린다.
pub fn register(app: &AppHandle, settings: &Settings) {
    let manager = app.global_shortcut();
    let _ = manager.unregister_all();
    let mut errors = Vec::new();
    for (name, raw, action) in bindings(settings) {
        if raw.is_empty() {
            continue;
        }
        let result = manager.on_shortcut(raw, move |app, _, event| {
            if event.state() == ShortcutState::Pressed {
                in_background(app, action);
            }
        });
        if result.is_err() {
            errors.push(ShortcutError {
                action: name,
                shortcut: raw.to_string(),
                message: format!("{raw}은(는) 다른 프로그램이 쓰고 있어 등록하지 못했습니다. 다른 조합으로 바꿔 주세요."),
            });
        }
    }
    *lock(&app.state::<AppState>().shortcut_errors) = errors;
    tray::mark_dirty(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_shortcuts_before_saving_them() {
        assert!(validate(&Settings::default()).is_ok());
        assert!(validate(&Settings { shortcut_new: String::new(), ..Default::default() }).is_ok());
        for bad in ["Ctrl+Alt+M", "N", "Ctrl+없는키"] {
            assert!(validate(&Settings { shortcut_new: bad.into(), ..Default::default() }).is_err(), "{bad}");
        }
    }
}
