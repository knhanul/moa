//! 화면과 주고받는 자료. 필드 이름과 뜻은 `@nuni-moa/core`의 타입과 같다.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoTag {
    pub id: String,
    pub name: String,
    pub full_path: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub original_filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub status: &'static str,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub sort_order: i64,
    pub is_inline: bool,
    /// 화면은 `resolveAttachmentUrl`로 주소를 만들므로 비워 둔다.
    pub url: String,
    pub created_at: String,
    #[serde(skip)]
    pub storage_key: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memo {
    pub id: String,
    pub title: String,
    pub custom_title: Option<String>,
    pub auto_title: String,
    pub content_html: String,
    pub content_text: String,
    pub schema_version: i64,
    /// 이 PC의 `local_revision`
    pub revision: i64,
    pub content_hash: String,
    pub last_save_id: Option<String>,
    pub source: String,
    pub is_imported: bool,
    pub external_ai_allowed: bool,
    pub is_favorite: bool,
    pub last_viewed_at: Option<String>,
    pub tags: Vec<MemoTag>,
    pub attachments: Vec<Attachment>,
    pub created_at: String,
    pub updated_at: String,
    pub trashed_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoPayload {
    pub content_html: String,
    pub custom_title: Option<String>,
    pub tag_ids: Vec<String>,
    pub tag_paths: Vec<String>,
    pub attachment_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveInput {
    /// 새 메모도 창을 열 때 ID를 정하므로 항상 있다.
    pub memo_id: String,
    /// 아직 만들지 않은 메모는 없다.
    pub revision: Option<i64>,
    pub payload: MemoPayload,
    pub save_id: String,
    pub autosave: bool,
    #[serde(default)]
    pub keep_version: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagCandidate {
    pub id: String,
    pub name: String,
    pub full_path: String,
    pub is_favorite: bool,
    pub is_recent: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoListItem {
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub tag_paths: Vec<String>,
    pub attachment_count: i64,
    pub updated_at: String,
    pub trashed_at: Option<String>,
    pub is_open: bool,
    pub color: Option<String>,
}

pub const NOTE_COLORS: [&str; 8] =
    ["yellow", "white", "orange", "pink", "purple", "blue", "mint", "green"];
pub const DEFAULT_NOTE_WIDTH: f64 = 320.0;
pub const DEFAULT_NOTE_HEIGHT: f64 = 300.0;
pub const MIN_NOTE_WIDTH: f64 = 240.0;
pub const MIN_NOTE_HEIGHT: f64 = 160.0;

/// 포스트잇 한 장의 화면 배치. 위치는 물리 픽셀, 크기는 배율을 뺀 논리 픽셀이다.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteView {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: f64,
    pub height: f64,
    pub monitor: Option<String>,
    pub scale: f64,
    pub color: String,
    pub opacity: f64,
    pub font_size: i64,
    pub pinned: bool,
    pub is_open: bool,
}

impl Default for NoteView {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: DEFAULT_NOTE_WIDTH,
            height: DEFAULT_NOTE_HEIGHT,
            monitor: None,
            scale: 1.0,
            color: NOTE_COLORS[0].to_string(),
            opacity: 1.0,
            font_size: 15,
            pinned: false,
            is_open: true,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NoteViewPatch {
    pub color: Option<String>,
    pub opacity: Option<f64>,
    pub font_size: Option<i64>,
    pub pinned: Option<bool>,
}

impl NoteView {
    pub fn apply(&mut self, patch: &NoteViewPatch) {
        if let Some(c) = patch.color.as_deref().filter(|c| NOTE_COLORS.contains(c)) {
            self.color = c.to_string();
        }
        if let Some(o) = patch.opacity.filter(|o| o.is_finite()) {
            self.opacity = o.clamp(0.3, 1.0);
        }
        if let Some(s) = patch.font_size {
            self.font_size = s.clamp(11, 28);
        }
        if let Some(p) = patch.pinned {
            self.pinned = p;
        }
    }
}

/// 저장에 실패한 내용을 DB와 별도로 남긴 복구 초안
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub memo_id: String,
    pub payload: MemoPayload,
    pub base_revision: Option<i64>,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// 윈도우 시작 때 자동 실행되면 포스트잇을 펼치지 않고 트레이에만 둔다.
    pub start_in_tray: bool,
    /// 다시 실행할 때 열려 있던 포스트잇을 복원한다.
    pub restore_notes: bool,
    pub shortcut_new: String,
    pub shortcut_list: String,
    pub shortcut_toggle: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            start_in_tray: false,
            restore_notes: true,
            shortcut_new: "Ctrl+Alt+N".into(),
            shortcut_list: "Ctrl+Alt+M".into(),
            shortcut_toggle: "Ctrl+Alt+H".into(),
        }
    }
}
