//! `moa-file` 주소로 첨부 이미지를 보여 준다. 첨부 ID만 받으므로 다른 경로의 파일은 읽을 수 없다.

use std::borrow::Cow;

use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, UriSchemeResponder};

use crate::files::is_inline_image;
use crate::state::AppState;

pub const SCHEME: &str = "moa-file";

fn reply(status: StatusCode) -> Response<Cow<'static, [u8]>> {
    let mut response = Response::new(Cow::Borrowed(&[] as &[u8]));
    *response.status_mut() = status;
    response
}

fn respond(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    if request.method() != Method::GET {
        return reply(StatusCode::METHOD_NOT_ALLOWED);
    }
    let state = app.state::<AppState>();
    let id = request.uri().path().trim_start_matches('/');
    let Ok(Some(att)) = state.store.attachment(id) else { return reply(StatusCode::NOT_FOUND) };
    if !is_inline_image(&att.mime_type) {
        return reply(StatusCode::FORBIDDEN);
    }
    let Ok(bytes) = std::fs::read(state.store.attachment_path(&att.storage_key)) else {
        return reply(StatusCode::NOT_FOUND);
    };
    Response::builder()
        .header(header::CONTENT_TYPE, att.mime_type)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        // 같은 ID의 내용은 바뀌지 않는다.
        .header(header::CACHE_CONTROL, "private, max-age=31536000, immutable")
        .body(Cow::Owned(bytes))
        .unwrap_or_else(|_| reply(StatusCode::INTERNAL_SERVER_ERROR))
}

pub fn handle(app: &AppHandle, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = app.clone();
    std::thread::spawn(move || responder.respond(respond(&app, &request)));
}
