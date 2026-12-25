//! 첨부파일 저장 규칙. 파일 형식 판별은 서버의 `services/attachments.ts`와 같다.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};

pub const MAX_ATTACHMENT_BYTES: usize = 100 * 1024 * 1024;

const BLOCKED_EXTENSIONS: [&str; 14] = [
    "exe", "dll", "bat", "cmd", "sh", "ps1", "msi", "com", "scr", "vbs", "js", "mjs", "cjs", "hta",
];

/// 두 번 눌러 바로 열 수 있는 형식. 그 밖의 파일은 저장해서 직접 열게 한다.
const OPENABLE_EXTENSIONS: [&str; 24] = [
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "pdf", "txt", "csv", "md", "log", "hwp", "hwpx",
    "doc", "docx", "xls", "xlsx", "ppt", "pptx", "rtf", "zip", "mp3", "mp4",
];

const INLINE_IMAGE_MIMES: [&str; 6] =
    ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif"];

pub fn is_inline_image(mime: &str) -> bool {
    INLINE_IMAGE_MIMES.contains(&mime)
}

pub fn extension(filename: &str) -> String {
    Path::new(filename).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase()
}

pub fn is_openable(filename: &str) -> bool {
    OPENABLE_EXTENSIONS.contains(&extension(filename).as_str())
}

pub fn sanitize_filename(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c })
        .take(200)
        .collect();
    // 윈도우는 이름 끝의 점과 공백을 지우므로 확장자 검사를 피해 갈 수 있다.
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']);
    if cleaned.is_empty() { "file".into() } else { cleaned.into() }
}

pub fn sniff_mime(bytes: &[u8], declared: &str, filename: &str) -> String {
    let ext = extension(filename);
    let known = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else if bytes.starts_with(b"%PDF") {
        Some("application/pdf")
    } else if bytes.starts_with(b"PK\x03") || bytes.starts_with(b"PK\x05") {
        Some(match ext.as_str() {
            "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "hwpx" => "application/hwp+zip",
            _ => "application/zip",
        })
    } else if declared == "image/svg+xml" || ext == "svg" {
        Some("application/octet-stream")
    } else if declared == "text/html" || ext == "html" || ext == "htm" {
        Some("text/plain")
    } else {
        None
    };
    match known {
        Some(m) => m.to_string(),
        None if declared.is_empty() => "application/octet-stream".into(),
        None => declared.to_string(),
    }
}

pub fn check_upload(bytes: &[u8], filename: &str) -> AppResult<()> {
    if bytes.is_empty() {
        return Err(AppError::bad_request("EMPTY_FILE", "빈 파일은 첨부할 수 없습니다."));
    }
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        let mb = MAX_ATTACHMENT_BYTES / 1024 / 1024;
        return Err(AppError::bad_request("FILE_TOO_LARGE", format!("파일은 {mb}MB까지 첨부할 수 있습니다.")));
    }
    let ext = extension(filename);
    if BLOCKED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(AppError::bad_request("BLOCKED_FILE", format!("보안상 .{ext} 실행 파일은 첨부할 수 없습니다.")));
    }
    Ok(())
}

/// 임시 파일에 다 쓴 뒤 이름을 바꾼다. 도중에 꺼져도 반만 쓴 파일이 남지 않는다.
pub fn write_atomic(tmp_dir: &Path, target: &Path, bytes: &[u8]) -> AppResult<()> {
    fs::create_dir_all(tmp_dir)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp: PathBuf = tmp_dir.join(format!("{}.part", uuid::Uuid::new_v4()));
    let written = File::create(&tmp)
        .and_then(|mut f| f.write_all(bytes).and_then(|_| f.sync_all()))
        .and_then(|_| fs::rename(&tmp, target));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    Ok(written?)
}

/// 폴더 안을 비운다. 다른 프로그램이 열고 있는 파일은 다음 기회에 지운다.
pub fn clear_dir(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            clear_dir(&path);
            let _ = fs::remove_dir(&path);
            continue;
        }
        // 윈도우는 읽기 전용 파일을 지우지 못한다.
        #[cfg(windows)]
        if let Ok(meta) = fs::metadata(&path) {
            let mut permissions = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            permissions.set_readonly(false);
            let _ = fs::set_permissions(&path, permissions);
        }
        let _ = fs::remove_file(&path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_names_and_blocks_programs() {
        assert_eq!(sanitize_filename("C:\\사진\\영수증?.png"), "영수증_.png");
        assert_eq!(sanitize_filename("../../a.txt"), "a.txt");
        assert_eq!(sanitize_filename("run.exe. "), "run.exe");
        assert_eq!(sanitize_filename(""), "file");
        assert!(check_upload(b"x", "run.EXE").is_err());
        assert!(check_upload(b"", "a.txt").is_err());
        assert!(check_upload(b"x", "a.hwp").is_ok());
        assert!(is_openable("보고서.HWP") && !is_openable("a.lnk") && !is_openable("이름없음"));
    }

    #[test]
    fn neutralizes_svg_and_html() {
        assert_eq!(sniff_mime(b"<svg/>", "image/svg+xml", "a.svg"), "application/octet-stream");
        assert_eq!(sniff_mime(b"<html>", "text/html", "a.html"), "text/plain");
        assert_eq!(sniff_mime(&[0x89, b'P', b'N', b'G', 0], "", "a"), "image/png");
    }
}
