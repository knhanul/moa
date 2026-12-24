//! 시작, 저장 위치, 종료.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::store::Store;
use crate::{files, notes, tray};

const FLUSH_TIMEOUT: Duration = Duration::from_secs(8);
const LOCATION_FILE: &str = "location.json";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Location {
    data_dir: PathBuf,
}

/// 자료 폴더를 찾는다. 사용자가 옮긴 곳이 없으면(뽑힌 디스크 등) 빈 자료로 시작하지 않고 멈춘다.
fn data_dir(config_dir: &Path) -> AppResult<PathBuf> {
    if let Some(dir) = std::env::var_os("MOA_DATA_DIR").filter(|d| !d.is_empty()) {
        return Ok(dir.into());
    }
    let raw = match fs::read(config_dir.join(LOCATION_FILE)) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(config_dir.join("data")),
        Err(e) => return Err(e.into()),
    };
    let location: Location = serde_json::from_slice(&raw).map_err(AppError::internal)?;
    if !location.data_dir.join("moa.db").is_file() {
        return Err(AppError::storage(format!(
            "메모를 저장한 폴더를 찾을 수 없습니다.\n{}\n\n디스크가 연결되어 있는지 확인한 뒤 다시 실행해 주세요.",
            location.data_dir.display()
        )));
    }
    Ok(location.data_dir)
}

pub fn open_state(app: &AppHandle) -> AppResult<AppState> {
    let config_dir = app.path().app_local_data_dir()?;
    fs::create_dir_all(&config_dir)?;
    let store = Store::open(&data_dir(&config_dir)?)?;
    Ok(AppState::new(store, config_dir))
}

/// 자리 기록, 트레이 메뉴 갱신, 모니터 변화 확인을 맡는 가벼운 반복 작업
pub fn start_housekeeping(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut screens = notes::screens(&app);
        for tick in 1u64.. {
            std::thread::sleep(Duration::from_millis(500));
            if app.state::<AppState>().quitting.load(Ordering::SeqCst) {
                return;
            }
            if tick % 6 == 0 {
                let current = notes::screens(&app);
                if !current.is_empty() && current != screens {
                    screens = current;
                    notes::rescue_offscreen(&app);
                }
            }
            notes::remember_moved(&app);
            tray::refresh_if_dirty(&app);
        }
    });
}

/// 모든 포스트잇의 저장이 끝난 것을 확인한 뒤 종료한다.
pub fn quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    let failed = notes::flush_all(app, FLUSH_TIMEOUT);
    if !failed.is_empty() && !confirm_quit(app, failed.len()) {
        return;
    }
    notes::remember_moved(app);
    state.quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn confirm_quit(app: &AppHandle, count: usize) -> bool {
    app.dialog()
        .message(format!(
            "저장하지 못한 포스트잇이 {count}개 있습니다.\n지금 종료하면 마지막에 입력한 내용이 사라질 수 있습니다."
        ))
        .title("누니 모아")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("그래도 종료".into(), "돌아가기".into()))
        .blocking_show()
}

/// SQLite의 WAL은 네트워크 드라이브에서 안전하지 않다.
fn is_network_path(path: &Path) -> bool {
    if path.to_string_lossy().starts_with(r"\\") {
        return true;
    }
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDriveTypeW(root: *const u16) -> u32;
        }
        const DRIVE_REMOTE: u32 = 4;
        if let Some(std::path::Component::Prefix(p)) = path.components().next() {
            let root: Vec<u16> =
                p.as_os_str().to_string_lossy().encode_utf16().chain("\\\0".encode_utf16()).collect();
            // SAFETY: 0으로 끝나는 UTF-16 문자열이며 호출이 끝날 때까지 살아 있다.
            return unsafe { GetDriveTypeW(root.as_ptr()) } == DRIVE_REMOTE;
        }
    }
    false
}

/// 자료를 고른 폴더로 복사해 확인한 다음 그곳을 쓰도록 바꾸고 다시 시작한다.
/// 이전 폴더의 자료는 지우지 않는다.
pub fn move_data(app: &AppHandle, chosen: &Path) -> AppResult<()> {
    if is_network_path(chosen) {
        return Err(AppError::bad_request("NETWORK_PATH", "네트워크 드라이브에는 저장할 수 없습니다. 이 PC의 폴더를 골라 주세요."));
    }
    let is_empty = fs::read_dir(chosen).map(|mut d| d.next().is_none()).unwrap_or(true);
    let target = if is_empty { chosen.to_path_buf() } else { chosen.join("누니모아") };

    if !notes::flush_all(app, FLUSH_TIMEOUT).is_empty() {
        return Err(AppError::storage("저장하지 못한 포스트잇이 있어 옮기지 않았습니다. 먼저 저장을 확인해 주세요."));
    }
    notes::remember_moved(app);
    let state = app.state::<AppState>();
    // 복사한 뒤 입력한 글이 옛 폴더에 남지 않도록, 다시 시작할 때까지 화면을 치워 둔다.
    let was_visible = notes::any_note_visible(app);
    notes::hide_all(app);
    let moved = state.store.copy_to(&target).and_then(|guard| {
        let raw = serde_json::to_vec_pretty(&Location { data_dir: target.clone() }).map_err(AppError::internal)?;
        files::write_atomic(&state.config_dir, &state.config_dir.join(LOCATION_FILE), &raw)?;
        Ok(guard)
    });
    match moved {
        Ok(guard) => {
            state.quitting.store(true, Ordering::SeqCst);
            // 프로세스가 끝날 때까지 옛 자료에 쓰지 못하게 잠금을 풀지 않는다.
            std::mem::forget(guard);
            app.request_restart();
            Ok(())
        }
        Err(err) => {
            if was_visible {
                let _ = notes::show_all(app);
            }
            Err(err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_data_folder_is_an_error_instead_of_an_empty_start() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(data_dir(dir.path()).unwrap(), dir.path().join("data"));
        let gone = Location { data_dir: dir.path().join("없음") };
        fs::write(dir.path().join(LOCATION_FILE), serde_json::to_vec(&gone).unwrap()).unwrap();
        assert_eq!(data_dir(dir.path()).unwrap_err().status, 503);
        fs::create_dir(&gone.data_dir).unwrap();
        fs::write(gone.data_dir.join("moa.db"), b"").unwrap();
        assert_eq!(data_dir(dir.path()).unwrap(), gone.data_dir);
    }

    #[test]
    fn refuses_network_folders() {
        assert!(is_network_path(Path::new(r"\\server\share")));
    }
}
