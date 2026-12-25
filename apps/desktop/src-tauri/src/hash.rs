//! `packages/core/src/document.ts`의 canonicalizeMemoForHash와 같은 결과를 낸다.

use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

use crate::tags::normalize_tag;

pub const DOCUMENT_SCHEMA_VERSION: i64 = 1;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HashAttachment {
    pub is_inline: bool,
    pub sha256: String,
    pub sort_order: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Canonical {
    attachments: Vec<HashAttachment>,
    content_html: String,
    custom_title: Option<String>,
    schema_version: i64,
    tags: Vec<String>,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn normalize_html(html: &str) -> String {
    static BETWEEN_TAGS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r">\s+<").unwrap());
    let nfc: String = html.nfc().collect::<String>().replace("\r\n", "\n").replace('\r', "\n");
    BETWEEN_TAGS.replace_all(&nfc, "><").trim().to_string()
}

pub fn canonical_json(
    custom_title: Option<&str>,
    content_html: &str,
    tag_paths: &[String],
    attachments: &[HashAttachment],
) -> String {
    let mut tags: Vec<String> =
        tag_paths.iter().map(|t| normalize_tag(t)).filter(|t| !t.is_empty()).collect();
    // JavaScript는 문자열을 UTF-16 단위로 비교한다.
    tags.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    tags.dedup();

    let mut attachments: Vec<HashAttachment> = attachments
        .iter()
        .map(|a| HashAttachment { sha256: a.sha256.to_lowercase(), ..a.clone() })
        .collect();
    attachments.sort_by(|a, b| a.sort_order.cmp(&b.sort_order).then(a.sha256.cmp(&b.sha256)));

    serde_json::to_string(&Canonical {
        attachments,
        content_html: normalize_html(content_html),
        custom_title: custom_title
            .filter(|t| !t.is_empty())
            .map(|t| t.nfc().collect::<String>().trim().to_string()),
        schema_version: DOCUMENT_SCHEMA_VERSION,
        tags,
    })
    .expect("plain strings always serialize")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_shared_hash_vectors() {
        let raw = include_str!("../../../../fixtures/hash-test-vectors.json");
        let vectors: serde_json::Value = serde_json::from_str(raw).unwrap();
        let vectors = vectors.as_array().unwrap();
        assert!(!vectors.is_empty());
        for v in vectors {
            let input = &v["input"];
            let strings = |key: &str| -> Vec<String> {
                input[key].as_array().unwrap().iter().map(|s| s.as_str().unwrap().into()).collect()
            };
            let attachments: Vec<HashAttachment> = input["attachments"]
                .as_array()
                .unwrap()
                .iter()
                .map(|a| HashAttachment {
                    is_inline: a["isInline"].as_bool().unwrap(),
                    sha256: a["sha256"].as_str().unwrap().into(),
                    sort_order: a["sortOrder"].as_i64().unwrap(),
                })
                .collect();
            let json = canonical_json(
                input["customTitle"].as_str(),
                input["contentHtml"].as_str().unwrap(),
                &strings("tagPaths"),
                &attachments,
            );
            assert_eq!(json, v["canonical"].as_str().unwrap(), "{}", v["name"]);
            assert_eq!(sha256_hex(json.as_bytes()), v["sha256"].as_str().unwrap());
        }
    }
}
