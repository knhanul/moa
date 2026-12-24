//! 누니 모아 Windows 포스트잇.
//!
//! 화면(`apps/desktop/src`)은 웹과 같은 편집기를 쓰고, 저장·창·트레이·파일은 모두 여기에서 처리한다.

mod commands;
mod error;
mod files;
mod geometry;
mod hash;
mod html;
mod lifecycle;
mod model;
mod notes;
mod protocol;
mod shortcuts;
mod state;
mod store;
mod tags;
mod tray;

use tauri::{AppHandle, Manager, RunEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use error::AppResult;

const AUTOSTART_ARG: &str = "--autostart";

/// 창 만들기와 DB 작업을 주 스레드 밖에서 실행한다.
pub(crate) fn in_background(app: &AppHandle, work: impl FnOnce(&AppHandle) -> AppResult<()> + Send + 'static) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(err) = work(&app) {
            eprintln!("{err}");
        }
    });
}

fn start(app: &AppHandle) -> AppResult<()> {
    app.manage(lifecycle::open_state(app)?);
    tray::create(app)?;
    shortcuts::register(app, &app.state::<state::AppState>().store.settings()?);
    lifecycle::start_housekeeping(app);
    let auto_started = std::env::args().any(|a| a == AUTOSTART_ARG);
    in_background(app, move |app| notes::restore_at_start(app, auto_started));
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| in_background(app, notes::activate)))
        .plugin(tauri_plugin_autostart::Builder::new().arg(AUTOSTART_ARG).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .register_asynchronous_uri_scheme_protocol(protocol::SCHEME, |ctx, request, responder| {
            protocol::handle(ctx.app_handle(), request, responder)
        })
        .invoke_handler(tauri::generate_handler![
            commands::note_init,
            commands::save_memo,
            commands::save_draft,
            commands::delete_draft,
            commands::search_tags,
            commands::update_note_view,
            commands::new_note,
            commands::open_note,
            commands::close_note,
            commands::minimize_note,
            commands::flush_done,
            commands::upload_attachment,
            commands::open_attachment,
            commands::open_link,
            commands::list_memos,
            commands::trash_memo,
            commands::restore_memo,
            commands::show_list,
            commands::show_settings,
            commands::toggle_notes,
            commands::quit_app,
            commands::get_settings,
            commands::update_settings,
            commands::set_autostart,
            commands::open_data_dir,
            commands::move_data_dir,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            if let Err(err) = start(&handle) {
                // 자료를 열 수 없으면 빈 화면으로 시작하지 않고 이유를 알린 뒤 끝낸다.
                std::thread::spawn(move || {
                    handle.dialog().message(err.message).title("누니 모아").kind(MessageDialogKind::Error).blocking_show();
                    handle.exit(1);
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("앱을 시작하지 못했습니다")
        .run(|_, event| {
            // 창을 모두 닫아도 트레이에 남는다. 완전 종료는 종료 코드를 지정해 부른다.
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                api.prevent_exit();
            }
        });
}
