//! `packages/core/src/tags.ts`의 태그 경로 규칙과 같다.

use regex::Regex;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

pub const MAX_TAG_DEPTH: usize = 8;
pub const MAX_TAG_SEGMENT_LENGTH: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub struct TagPath {
    pub segments: Vec<String>,
    pub normalized_segments: Vec<String>,
}

impl TagPath {
    pub fn display(&self) -> String {
        self.segments.join("/")
    }
    pub fn normalized(&self) -> String {
        self.normalized_segments.join("/")
    }
}

pub fn normalize_tag(raw: &str) -> String {
    raw.nfkc().collect::<String>().trim().to_lowercase()
}

fn is_forbidden(c: char) -> bool {
    c.is_whitespace() || c.is_control() || "#\\<>:\"|?*".contains(c)
}

pub fn parse_tag_path(raw: &str) -> Result<TagPath, String> {
    let trimmed = raw.trim().trim_start_matches('#');
    if trimmed.is_empty() {
        return Err("태그 이름이 비어 있습니다.".into());
    }
    if trimmed.starts_with('/') || trimmed.ends_with('/') || trimmed.contains("//") {
        return Err("태그 경로에 빈 구간(/)이 있습니다.".into());
    }
    let raw_segments: Vec<&str> = trimmed.split('/').collect();
    if raw_segments.len() > MAX_TAG_DEPTH {
        return Err(format!("태그는 최대 {MAX_TAG_DEPTH}단계까지 지원합니다."));
    }
    let mut segments = Vec::new();
    for seg in raw_segments {
        let clean = seg.trim();
        if clean.is_empty() {
            return Err("태그 경로에 빈 구간이 있습니다.".into());
        }
        if clean == "." || clean == ".." {
            return Err("태그 이름에 . 또는 ..은 사용할 수 없습니다.".into());
        }
        if clean.encode_utf16().count() > MAX_TAG_SEGMENT_LENGTH {
            return Err(format!("태그 이름은 {MAX_TAG_SEGMENT_LENGTH}자 이하이어야 합니다."));
        }
        if clean.chars().any(is_forbidden) {
            return Err("태그 이름에 사용할 수 없는 문자가 포함되어 있습니다.".into());
        }
        segments.push(clean.to_string());
    }
    let normalized_segments = segments.iter().map(|s| normalize_tag(s)).collect();
    Ok(TagPath { segments, normalized_segments })
}

/// 본문 글자 속의 `#태그`. 앞 글자(1번 묶음)와 태그 경로(2번 묶음)를 나눠 잡는다.
pub static HASHTAG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(^|[\s(\[{"'.,!?;:])#([\p{L}\p{N}_\-+]+(?:/[\p{L}\p{N}_\-+]+)*)"#).unwrap()
});
static URL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)https?://\S+|www\.\S+").unwrap());
static HEX_COLOR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$").unwrap()
});

pub fn extract_hashtags(text: &str) -> Vec<String> {
    let without_urls = URL_RE.replace_all(text, " ");
    let mut seen = Vec::new();
    let mut out = Vec::new();
    for cap in HASHTAG_RE.captures_iter(&without_urls) {
        let body = &cap[2];
        if HEX_COLOR_RE.is_match(body) {
            continue;
        }
        if let Ok(path) = parse_tag_path(body) {
            let norm = path.normalized();
            if !seen.contains(&norm) {
                seen.push(norm);
                out.push(path.display());
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_shared_tag_rules() {
        let ok = parse_tag_path("#생활/부동산/Ａ동/201호").unwrap();
        assert_eq!(ok.display(), "생활/부동산/Ａ동/201호");
        assert_eq!(ok.normalized(), "생활/부동산/a동/201호");
        assert!(parse_tag_path("a/b/c/d/e/f/g/h").is_ok());
        for bad in ["", "#", "/a", "a/", "a//b", "a/../b", "a b", "a:b", "a/b/c/d/e/f/g/h/i"] {
            assert!(parse_tag_path(bad).is_err(), "{bad}");
        }
        assert!(parse_tag_path(&"가".repeat(65)).is_err());
    }

    #[test]
    fn skips_urls_and_hex_colors() {
        assert_eq!(
            extract_hashtags("시작 #업무/회의 https://a.test/#frag #fff (#공유) #업무/회의"),
            vec!["업무/회의", "공유"]
        );
    }
}
