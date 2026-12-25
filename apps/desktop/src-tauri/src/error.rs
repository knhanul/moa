use crate::model::Memo;
use serde::Serialize;

/// 화면에 전달되는 오류. 모양은 웹의 ApiError와 같아서 `MemoAutosaver`가 그대로 해석한다.
/// - 409 + CONFLICT: 자동 저장을 멈추고 선택을 기다린다.
/// - 5xx: 같은 저장 요청을 자동으로 다시 보낸다.
/// - 그 밖의 4xx: 다음 입력 때 다시 저장한다.
#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<ErrorPayload>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ErrorPayload {
    pub current: Box<Memo>,
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into(), payload: None }
    }

    pub fn bad_request(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(400, code, message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(404, "NOT_FOUND", message)
    }

    pub fn conflict(current: Memo) -> Self {
        Self {
            payload: Some(ErrorPayload { current: Box::new(current) }),
            ..Self::new(409, "CONFLICT", "다른 창에서 먼저 수정되었습니다. 내용을 확인해 주세요.")
        }
    }

    pub fn storage(message: impl Into<String>) -> Self {
        Self::new(503, "STORAGE", message)
    }

    pub fn internal(message: impl std::fmt::Display) -> Self {
        Self::new(500, "INTERNAL", message.to_string())
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

impl std::error::Error for AppError {}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode;
        let message = match err.sqlite_error_code() {
            Some(ErrorCode::DiskFull) => "디스크 공간이 부족해 저장하지 못했습니다.".to_string(),
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => {
                "다른 프로그램이 데이터 파일을 사용하고 있습니다.".to_string()
            }
            _ => format!("데이터 파일을 처리하지 못했습니다: {err}"),
        };
        Self::storage(message)
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        Self::storage(format!("파일을 처리하지 못했습니다: {err}"))
    }
}

impl From<tauri::Error> for AppError {
    fn from(err: tauri::Error) -> Self {
        Self::internal(err)
    }
}
