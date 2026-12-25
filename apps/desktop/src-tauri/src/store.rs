//! 로컬 원본 저장소: SQLite와 첨부 폴더. 쓰기는 모두 여기를 거친다.
//!
//! 저장 규칙은 서버의 `services/memos.ts`, `memo-versions.ts`, `tags.ts`와 같다.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use chrono::{DateTime, Local, SecondsFormat, Utc};
use rusqlite::backup::Backup;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Transaction, TransactionBehavior};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::files;
use crate::hash::{canonical_json, sha256_hex, HashAttachment, DOCUMENT_SCHEMA_VERSION};
use crate::html::{self, is_uuid, TagIndex};
use crate::model::*;
use crate::tags::{normalize_tag, parse_tag_path, MAX_TAG_DEPTH};

const MIGRATIONS: [&str; 1] = [include_str!("../migrations/001_init.sql")];
const DB_FILE: &str = "moa.db";
const SUBDIRS: [&str; 5] = ["attachments", "thumbnails", "backups", "drafts", "tmp"];

/// 이 시간 안의 자동 저장은 수정 기록 하나로 묶는다.
const VERSION_INTERVAL_SECS: i64 = 5 * 60;
const MAX_VERSIONS_PER_MEMO: i64 = 50;

pub struct Store {
    root: PathBuf,
    conn: Mutex<Connection>,
}

pub fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn fallback_title(created_at: &str) -> String {
    let at = DateTime::parse_from_rfc3339(created_at).map_or_else(|_| Local::now(), |d| d.with_timezone(&Local));
    at.format("%Y-%m-%d %H:%M").to_string()
}

/// 글이 한꺼번에 많이 줄었는지. 이전 내용을 되찾고 싶을 수 있어 기록을 남긴다.
fn is_large_deletion(before: &str, after: &str) -> bool {
    let (before, after) = (before.encode_utf16().count(), after.encode_utf16().count());
    let removed = before.saturating_sub(after);
    removed >= 20 && removed * 5 >= before
}

impl Store {
    pub fn open(root: &Path) -> AppResult<Self> {
        for dir in SUBDIRS {
            fs::create_dir_all(root.join(dir))?;
        }
        // 지난 실행이 남긴 임시 파일과, 열어 보려고 만든 첨부 사본
        files::clear_dir(&root.join("tmp"));
        let mut conn = Connection::open(root.join(DB_FILE))?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "FULL")?;
        conn.pragma_update(None, "foreign_keys", true)?;
        migrate(&mut conn)?;
        conn.execute(
            "INSERT INTO app_meta (key, value) VALUES ('store_id', ?1) ON CONFLICT DO NOTHING",
            [Uuid::new_v4().to_string()],
        )?;
        Ok(Self { root: root.to_path_buf(), conn: Mutex::new(conn) })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        // 앞선 작업이 멈췄더라도 트랜잭션은 되돌려졌으므로 연결은 계속 쓸 수 있다.
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[cfg(test)]
    pub fn store_id(&self) -> AppResult<String> {
        Ok(self.conn().query_row("SELECT value FROM app_meta WHERE key = 'store_id'", [], |r| r.get(0))?)
    }

    // ------------------------------------------------------------ 메모

    pub fn load_memo(&self, id: &str) -> AppResult<Option<Memo>> {
        load_memo(&self.conn(), id)
    }

    pub fn save_memo(&self, input: &SaveInput) -> AppResult<Memo> {
        if !is_uuid(&input.memo_id) || !is_uuid(&input.save_id) {
            return Err(AppError::bad_request("BAD_ID", "잘못된 저장 요청입니다."));
        }
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = load_memo(&tx, &input.memo_id)?;

        if let Some(cur) = &current {
            // 응답을 못 받은 저장을 다시 보낸 경우에는 이미 반영되어 있다.
            let repeated = cur.last_save_id.as_deref() == Some(input.save_id.as_str())
                && cur.revision == input.revision.unwrap_or(0) + 1;
            if repeated {
                return Ok(current.unwrap());
            }
            if input.revision != Some(cur.revision) {
                return Err(AppError::conflict(current.unwrap()));
            }
        } else if input.revision.is_some() {
            return Err(AppError::not_found("메모를 찾을 수 없습니다."));
        }

        let at = now();
        let created_at = current.as_ref().map_or(at.as_str(), |m| m.created_at.as_str()).to_string();
        let next = prepare(&tx, input, &created_at, &at)?;

        if let Some(cur) = &current {
            if cur.content_hash == next.content_hash && cur.content_html == next.content_html {
                return Ok(current.unwrap());
            }
            keep_version(&tx, cur, &next, input.keep_version, &at)?;
            tx.execute(
                "UPDATE memos SET custom_title = ?2, auto_title = ?3, content_html = ?4, content_text = ?5,
                        local_revision = local_revision + 1, content_hash = ?6, last_save_id = ?7, updated_at = ?8
                  WHERE id = ?1",
                params![
                    input.memo_id, next.custom_title, next.auto_title, next.content_html, next.content_text,
                    next.content_hash, input.save_id, at
                ],
            )?;
        } else {
            tx.execute(
                "INSERT INTO memos (id, custom_title, auto_title, content_html, content_text, schema_version,
                                    local_revision, content_hash, last_save_id, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?9)",
                params![
                    input.memo_id, next.custom_title, next.auto_title, next.content_html, next.content_text,
                    DOCUMENT_SCHEMA_VERSION, next.content_hash, input.save_id, at
                ],
            )?;
        }

        // 그대로인 연결은 건드리지 않아 최근에 쓴 태그 순서를 지킨다.
        let keep: HashSet<&str> = next.tags.iter().map(|(id, _)| id.as_str()).collect();
        for tag in current.iter().flat_map(|m| &m.tags) {
            if !keep.contains(tag.id.as_str()) {
                tx.execute("DELETE FROM memo_tags WHERE memo_id = ?1 AND tag_id = ?2", [&input.memo_id, &tag.id])?;
            }
        }
        for (tag_id, source) in &next.tags {
            tx.execute(
                "INSERT INTO memo_tags (memo_id, tag_id, source, created_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (memo_id, tag_id) DO UPDATE SET source = excluded.source",
                params![input.memo_id, tag_id, source, at],
            )?;
        }
        // 연결만 끊는다. 첨부 원본은 수정 기록과 휴지통에서 쓰일 수 있어 지우지 않는다.
        tx.execute("DELETE FROM memo_attachments WHERE memo_id = ?1", [&input.memo_id])?;
        for (i, att) in next.attachments.iter().enumerate() {
            tx.execute(
                "INSERT INTO memo_attachments (memo_id, attachment_id, sort_order, is_inline) VALUES (?1, ?2, ?3, ?4)",
                params![input.memo_id, att.id, i as i64, att.is_inline],
            )?;
        }
        cleanup_empty_auto_tags(&tx)?;
        let saved = load_memo(&tx, &input.memo_id)?.ok_or_else(|| AppError::internal("저장한 메모가 없습니다."))?;
        tx.commit()?;
        Ok(saved)
    }

    pub fn trash_memo(&self, id: &str) -> AppResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("UPDATE memos SET trashed_at = ?2 WHERE id = ?1 AND trashed_at IS NULL", [id, &now()])?;
        tx.execute("UPDATE note_windows SET is_open = 0 WHERE memo_id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn restore_memo(&self, id: &str) -> AppResult<()> {
        let changed = self.conn().execute("UPDATE memos SET trashed_at = NULL WHERE id = ?1", [id])?;
        if changed == 0 {
            return Err(AppError::not_found("메모를 찾을 수 없습니다."));
        }
        Ok(())
    }

    pub fn mark_viewed(&self, id: &str) -> AppResult<()> {
        self.conn().execute("UPDATE memos SET last_viewed_at = ?2 WHERE id = ?1", [id, &now()])?;
        Ok(())
    }

    /// 제목, 본문, 태그, 파일명에서 찾는다. 빈칸으로 나눈 낱말이 모두 들어 있어야 한다.
    pub fn list_memos(&self, query: &str, trashed: bool, limit: usize) -> AppResult<Vec<MemoListItem>> {
        let conn = self.conn();
        let mut sql = String::from(
            "SELECT m.id, COALESCE(NULLIF(m.custom_title, ''), m.auto_title), substr(m.content_text, 1, 600),
                    m.updated_at, m.trashed_at, COALESCE(w.is_open, 0), w.color,
                    (SELECT count(*) FROM memo_attachments ma WHERE ma.memo_id = m.id)
               FROM memos m LEFT JOIN note_windows w ON w.memo_id = m.id
              WHERE m.trashed_at IS ",
        );
        sql.push_str(if trashed { "NOT NULL" } else { "NULL" });
        let mut args: Vec<String> = Vec::new();
        for term in query.split_whitespace().take(8) {
            let escaped = term.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
            args.push(format!("%{escaped}%"));
            let n = args.len();
            sql.push_str(&format!(
                " AND (m.auto_title LIKE ?{n} ESCAPE '\\' OR COALESCE(m.custom_title, '') LIKE ?{n} ESCAPE '\\'
                    OR m.content_text LIKE ?{n} ESCAPE '\\'
                    OR EXISTS (SELECT 1 FROM memo_tags mt JOIN tags t ON t.id = mt.tag_id
                                WHERE mt.memo_id = m.id AND t.name LIKE ?{n} ESCAPE '\\')
                    OR EXISTS (SELECT 1 FROM memo_attachments ma JOIN attachments a ON a.id = ma.attachment_id
                                WHERE ma.memo_id = m.id AND a.original_filename LIKE ?{n} ESCAPE '\\'))"
            ));
        }
        sql.push_str(if trashed { " ORDER BY m.trashed_at DESC" } else { " ORDER BY m.updated_at DESC" });
        sql.push_str(&format!(", m.id LIMIT {limit}"));

        let mut items = conn
            .prepare(&sql)?
            .query_map(params_from_iter(args), |r| {
                let title: String = r.get(1)?;
                let text: String = r.get(2)?;
                Ok(MemoListItem {
                    id: r.get(0)?,
                    snippet: snippet(&text, &title),
                    title,
                    updated_at: r.get(3)?,
                    trashed_at: r.get(4)?,
                    is_open: r.get(5)?,
                    color: r.get(6)?,
                    attachment_count: r.get(7)?,
                    tag_paths: Vec::new(),
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let paths = tag_paths(&conn)?;
        let mut tags = conn.prepare("SELECT tag_id FROM memo_tags WHERE memo_id = ?1")?;
        for item in &mut items {
            item.tag_paths = tags
                .query_map([&item.id], |r| r.get::<_, String>(0))?
                .filter_map(|id| id.ok().and_then(|id| paths.get(&id).cloned()))
                .collect();
            item.tag_paths.sort();
        }
        Ok(items)
    }

    pub fn search_tags(&self, query: &str) -> AppResult<Vec<TagCandidate>> {
        let conn = self.conn();
        let q = normalize_tag(query.trim().trim_start_matches('#'));
        let recent: Vec<String> = conn
            .prepare(
                "SELECT mt.tag_id FROM memo_tags mt JOIN memos m ON m.id = mt.memo_id
                  WHERE m.trashed_at IS NULL ORDER BY mt.created_at DESC LIMIT 30",
            )?
            .query_map([], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        let paths = tag_paths(&conn)?;
        let mut scored = conn
            .prepare("SELECT id, name, normalized_name, is_favorite FROM tags")?
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, bool>(3)?))
            })?
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .filter_map(|(id, name, normalized, is_favorite)| {
                let full_path = paths.get(&id).cloned().unwrap_or_else(|| name.clone());
                let path_norm = normalize_tag(&full_path);
                let mut score = match () {
                    _ if q.is_empty() => 0,
                    _ if normalized == q => 100,
                    _ if normalized.starts_with(&q) => 60,
                    _ if path_norm.starts_with(&q) => 40,
                    _ if path_norm.contains(&q) => 10,
                    _ => return None,
                };
                let rank = recent.iter().position(|r| *r == id);
                score += if is_favorite { 20 } else { 0 };
                score += rank.map_or(0, |i| 15usize.saturating_sub(i).max(1));
                Some((score, TagCandidate { id, name, full_path, is_favorite, is_recent: rank.is_some() }))
            })
            .collect::<Vec<_>>();
        scored.sort_by(|(a, x), (b, y)| b.cmp(a).then_with(|| x.full_path.cmp(&y.full_path)));
        Ok(scored.into_iter().take(20).map(|(_, tag)| tag).collect())
    }

    // ------------------------------------------------------------ 첨부

    pub fn add_attachment(&self, filename: &str, declared_mime: &str, bytes: &[u8]) -> AppResult<Attachment> {
        let filename = files::sanitize_filename(filename);
        files::check_upload(bytes, &filename)?;
        let mime = files::sniff_mime(bytes, declared_mime, &filename);
        let size = files::is_inline_image(&mime).then(|| imagesize::blob_size(bytes).ok()).flatten();
        let id = Uuid::new_v4().to_string();
        let storage_key = format!("{}/{id}", &id[..2]);
        let path = self.attachment_path(&storage_key);
        files::write_atomic(&self.root.join("tmp"), &path, bytes)?;
        let att = Attachment {
            sha256: sha256_hex(bytes),
            size_bytes: bytes.len() as i64,
            width: size.map(|s| s.width as i64),
            height: size.map(|s| s.height as i64),
            original_filename: filename,
            mime_type: mime,
            status: "ready",
            sort_order: 0,
            is_inline: false,
            url: String::new(),
            created_at: now(),
            storage_key,
            id,
        };
        let inserted = self.conn().execute(
            "INSERT INTO attachments (id, storage_key, original_filename, mime_type, size_bytes, sha256, width, height, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                att.id, att.storage_key, att.original_filename, att.mime_type, att.size_bytes, att.sha256, att.width,
                att.height, att.created_at
            ],
        );
        if let Err(err) = inserted {
            let _ = fs::remove_file(path);
            return Err(err.into());
        }
        Ok(att)
    }

    pub fn attachment(&self, id: &str) -> AppResult<Option<Attachment>> {
        if !is_uuid(id) {
            return Ok(None);
        }
        Ok(self
            .conn()
            .query_row(&format!("SELECT {ATTACHMENT_COLUMNS}, 0, 0 FROM attachments a WHERE a.id = ?1"), [id], read_attachment)
            .optional()?)
    }

    pub fn attachment_path(&self, storage_key: &str) -> PathBuf {
        self.root.join("attachments").join(storage_key)
    }

    // ------------------------------------------------------------ 창 배치

    pub fn note_view(&self, memo_id: &str) -> AppResult<Option<NoteView>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT x, y, width, height, monitor, scale, color, opacity, font_size, pinned, is_open
                   FROM note_windows WHERE memo_id = ?1",
                [memo_id],
                |r| {
                    Ok(NoteView {
                        x: r.get(0)?,
                        y: r.get(1)?,
                        width: r.get(2)?,
                        height: r.get(3)?,
                        monitor: r.get(4)?,
                        scale: r.get(5)?,
                        color: r.get(6)?,
                        opacity: r.get(7)?,
                        font_size: r.get(8)?,
                        pinned: r.get(9)?,
                        is_open: r.get(10)?,
                    })
                },
            )
            .optional()?)
    }

    /// 아직 저장된 적 없는 빈 포스트잇은 메모가 없으므로 아무것도 남기지 않는다.
    pub fn put_note_view(&self, memo_id: &str, v: &NoteView) -> AppResult<()> {
        self.conn().execute(
            "INSERT INTO note_windows (memo_id, x, y, width, height, monitor, scale, color, opacity, font_size, pinned, is_open, updated_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 WHERE EXISTS (SELECT 1 FROM memos WHERE id = ?1)
             ON CONFLICT (memo_id) DO UPDATE SET x = excluded.x, y = excluded.y, width = excluded.width,
               height = excluded.height, monitor = excluded.monitor, scale = excluded.scale, color = excluded.color,
               opacity = excluded.opacity, font_size = excluded.font_size, pinned = excluded.pinned,
               is_open = excluded.is_open, updated_at = excluded.updated_at",
            params![
                memo_id, v.x, v.y, v.width, v.height, v.monitor, v.scale, v.color, v.opacity, v.font_size, v.pinned,
                v.is_open, now()
            ],
        )?;
        Ok(())
    }

    /// 다시 열어야 할 포스트잇. 먼저 만든 것부터 돌려준다.
    pub fn open_notes(&self) -> AppResult<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT m.id FROM note_windows w JOIN memos m ON m.id = w.memo_id
              WHERE w.is_open = 1 AND m.trashed_at IS NULL ORDER BY m.created_at",
        )?;
        let ids = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok(ids)
    }

    pub fn close_all_notes(&self) -> AppResult<()> {
        self.conn().execute("UPDATE note_windows SET is_open = 0", [])?;
        Ok(())
    }

    // ------------------------------------------------------------ 설정

    pub fn settings(&self) -> AppResult<Settings> {
        let raw: Option<String> =
            self.conn().query_row("SELECT value FROM settings WHERE key = 'app'", [], |r| r.get(0)).optional()?;
        Ok(raw.and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default())
    }

    pub fn put_settings(&self, settings: &Settings) -> AppResult<()> {
        let raw = serde_json::to_string(settings).map_err(AppError::internal)?;
        self.conn().execute(
            "INSERT INTO settings (key, value) VALUES ('app', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [raw],
        )?;
        Ok(())
    }

    // ------------------------------------------------------------ 복구 초안

    fn draft_path(&self, memo_id: &str) -> AppResult<PathBuf> {
        if !is_uuid(memo_id) {
            return Err(AppError::bad_request("BAD_ID", "잘못된 메모 ID입니다."));
        }
        Ok(self.root.join("drafts").join(format!("{memo_id}.json")))
    }

    /// DB에 저장하지 못한 내용을 파일로 남긴다. DB가 잠겨 있어도 쓸 수 있어야 해서 DB를 쓰지 않는다.
    pub fn put_draft(&self, draft: &Draft) -> AppResult<()> {
        let path = self.draft_path(&draft.memo_id)?;
        let raw = serde_json::to_vec(draft).map_err(AppError::internal)?;
        files::write_atomic(&self.root.join("tmp"), &path, &raw)
    }

    pub fn draft(&self, memo_id: &str) -> AppResult<Option<Draft>> {
        let raw = match fs::read(self.draft_path(memo_id)?) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        Ok(serde_json::from_slice(&raw).ok())
    }

    pub fn delete_draft(&self, memo_id: &str) -> AppResult<()> {
        match fs::remove_file(self.draft_path(memo_id)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    pub fn draft_ids(&self) -> Vec<String> {
        let Ok(dir) = fs::read_dir(self.root.join("drafts")) else { return Vec::new() };
        dir.flatten()
            .filter_map(|e| e.path().file_stem()?.to_str().filter(|s| is_uuid(s)).map(String::from))
            .collect()
    }

    // ------------------------------------------------------------ 저장 위치 변경

    /// 자료를 새 폴더에 복사하고 검증한다. 지금 폴더는 건드리지 않으므로 실패해도 그대로 쓸 수 있다.
    /// 돌려준 잠금을 쥐고 있는 동안에는 이쪽에 새로 저장되는 것이 없다.
    pub fn copy_to(&self, target: &Path) -> AppResult<MutexGuard<'_, Connection>> {
        let not_empty = target.exists() && fs::read_dir(target)?.next().is_some();
        if not_empty {
            return Err(AppError::bad_request("NOT_EMPTY", "비어 있는 폴더를 골라 주세요."));
        }
        if target.starts_with(&self.root) {
            return Err(AppError::bad_request("INSIDE", "지금 저장 폴더의 안쪽은 고를 수 없습니다."));
        }
        let existed = target.exists();
        let conn = self.conn();
        if let Err(err) = copy_store(&conn, &self.root, target) {
            // 방금 만든 불완전한 사본만 지운다. 원래 비어 있던 폴더는 남긴다.
            for name in SUBDIRS {
                let _ = fs::remove_dir_all(target.join(name));
            }
            for name in [DB_FILE, "moa.db-wal", "moa.db-shm"] {
                let _ = fs::remove_file(target.join(name));
            }
            if !existed {
                let _ = fs::remove_dir(target);
            }
            return Err(err);
        }
        Ok(conn)
    }
}

fn copy_store(source: &Connection, root: &Path, target: &Path) -> AppResult<()> {
    fs::create_dir_all(target)?;
    {
        let mut copy = Connection::open(target.join(DB_FILE))?;
        Backup::new(source, &mut copy)?.run_to_completion(256, Duration::ZERO, None)?;
        let check: String = copy.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if check != "ok" {
            return Err(AppError::storage("복사한 데이터 파일이 올바르지 않습니다."));
        }
    }
    for dir in ["attachments", "thumbnails", "backups", "drafts"] {
        copy_dir(&root.join(dir), &target.join(dir))?;
    }
    let mut stmt = source.prepare("SELECT storage_key, sha256, original_filename FROM attachments")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
    for row in rows {
        let (key, sha256, name) = row?;
        let bytes = fs::read(target.join("attachments").join(key))
            .map_err(|_| AppError::storage(format!("첨부파일 '{name}'을(를) 찾을 수 없습니다.")))?;
        if sha256_hex(&bytes) != sha256 {
            return Err(AppError::storage(format!("첨부파일 '{name}'의 내용이 원본과 다릅니다.")));
        }
    }
    Ok(())
}

fn copy_dir(from: &Path, to: &Path) -> AppResult<()> {
    fs::create_dir_all(to)?;
    if !from.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

fn migrate(conn: &mut Connection) -> AppResult<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > MIGRATIONS.len() as i64 {
        return Err(AppError::bad_request(
            "NEWER_DATA",
            "더 새로운 버전의 누니 모아에서 만든 자료입니다. 프로그램을 업데이트해 주세요.",
        ));
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i as i64 + 1)?;
        tx.commit()?;
    }
    Ok(())
}

// ---------------------------------------------------------------- 조회 도우미

const ATTACHMENT_COLUMNS: &str = "a.id, a.storage_key, a.original_filename, a.mime_type, a.size_bytes, a.sha256, a.width, a.height, a.created_at";

fn read_attachment(r: &rusqlite::Row<'_>) -> rusqlite::Result<Attachment> {
    Ok(Attachment {
        id: r.get(0)?,
        storage_key: r.get(1)?,
        original_filename: r.get(2)?,
        mime_type: r.get(3)?,
        size_bytes: r.get(4)?,
        sha256: r.get(5)?,
        width: r.get(6)?,
        height: r.get(7)?,
        created_at: r.get(8)?,
        sort_order: r.get(9)?,
        is_inline: r.get(10)?,
        status: "ready",
        url: String::new(),
    })
}

fn load_memo(conn: &Connection, id: &str) -> AppResult<Option<Memo>> {
    let memo = conn
        .query_row(
            "SELECT id, custom_title, auto_title, content_html, content_text, schema_version, local_revision,
                    content_hash, last_save_id, source, is_favorite, last_viewed_at, created_at, updated_at, trashed_at
               FROM memos WHERE id = ?1",
            [id],
            |r| {
                let custom_title: Option<String> = r.get(1)?;
                let auto_title: String = r.get(2)?;
                Ok(Memo {
                    id: r.get(0)?,
                    title: custom_title.clone().filter(|t| !t.is_empty()).unwrap_or_else(|| auto_title.clone()),
                    custom_title,
                    auto_title,
                    content_html: r.get(3)?,
                    content_text: r.get(4)?,
                    schema_version: r.get(5)?,
                    revision: r.get(6)?,
                    content_hash: r.get(7)?,
                    last_save_id: r.get(8)?,
                    source: r.get(9)?,
                    is_imported: false,
                    external_ai_allowed: false,
                    is_favorite: r.get(10)?,
                    last_viewed_at: r.get(11)?,
                    created_at: r.get(12)?,
                    updated_at: r.get(13)?,
                    trashed_at: r.get(14)?,
                    tags: Vec::new(),
                    attachments: Vec::new(),
                })
            },
        )
        .optional()?;
    let Some(mut memo) = memo else { return Ok(None) };
    let paths = tag_paths(conn)?;
    memo.tags = conn
        .prepare("SELECT t.id, t.name, mt.source FROM memo_tags mt JOIN tags t ON t.id = mt.tag_id WHERE mt.memo_id = ?1 ORDER BY t.name")?
        .query_map([id], |r| {
            let (id, name): (String, String) = (r.get(0)?, r.get(1)?);
            Ok(MemoTag { full_path: paths.get(&id).cloned().unwrap_or_else(|| name.clone()), id, name, source: r.get(2)? })
        })?
        .collect::<Result<_, _>>()?;
    memo.attachments = conn
        .prepare(&format!(
            "SELECT {ATTACHMENT_COLUMNS}, ma.sort_order, ma.is_inline FROM memo_attachments ma
               JOIN attachments a ON a.id = ma.attachment_id WHERE ma.memo_id = ?1 ORDER BY ma.sort_order"
        ))?
        .query_map([id], read_attachment)?
        .collect::<Result<_, _>>()?;
    Ok(Some(memo))
}

fn tag_paths(conn: &Connection) -> AppResult<HashMap<String, String>> {
    Ok(conn
        .prepare(
            "WITH RECURSIVE t(id, path) AS (
               SELECT id, name FROM tags WHERE parent_id IS NULL
               UNION ALL SELECT c.id, t.path || '/' || c.name FROM tags c JOIN t ON c.parent_id = t.id)
             SELECT id, path FROM t",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?)
}

/// `packages/core`의 buildMemoSnippet과 같다.
fn snippet(text: &str, title: &str) -> String {
    let mut skipped_title = false;
    let mut parts = Vec::new();
    for line in text.lines() {
        let words: Vec<&str> = line.split_whitespace().filter(|w| !w.starts_with('#')).collect();
        let line = words.join(" ");
        if line.is_empty() {
            continue;
        }
        if !skipped_title && line == title.trim() {
            skipped_title = true;
            continue;
        }
        parts.push(line);
    }
    parts.join(" ").chars().take(180).collect()
}

// ---------------------------------------------------------------- 저장 준비

struct Prepared {
    custom_title: Option<String>,
    auto_title: String,
    content_html: String,
    content_text: String,
    content_hash: String,
    /// 태그 ID와 붙은 까닭
    tags: Vec<(String, &'static str)>,
    attachments: Vec<PreparedAttachment>,
}

struct PreparedAttachment {
    id: String,
    filename: String,
    sha256: String,
    is_inline: bool,
}

fn prepare(tx: &Transaction<'_>, input: &SaveInput, created_at: &str, at: &str) -> AppResult<Prepared> {
    let payload = &input.payload;
    let bind_typed_tags = !input.autosave;
    let nodes = html::sanitize(&payload.content_html);
    let custom_title = payload
        .custom_title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| t.chars().take(200).collect::<String>());

    let inline: Vec<String> = html::inline_attachment_ids(&nodes);
    let mut attachments: Vec<PreparedAttachment> = Vec::new();
    let mut find = tx.prepare("SELECT original_filename, sha256 FROM attachments WHERE id = ?1")?;
    for id in payload.attachment_ids.iter().chain(&inline) {
        if attachments.iter().any(|a| a.id == *id) {
            continue;
        }
        if let Some((filename, sha256)) = find.query_row([id], |r| Ok((r.get(0)?, r.get(1)?))).optional()? {
            attachments.push(PreparedAttachment { id: id.clone(), filename, sha256, is_inline: inline.contains(id) });
        }
    }
    let known: HashSet<String> = attachments.iter().map(|a| a.id.clone()).collect();
    let nodes = html::keep_known_images(nodes, &known);

    if custom_title.is_none() && attachments.is_empty() && !html::is_meaningful(&nodes) {
        return Err(AppError::bad_request("EMPTY_MEMO", "내용이나 첨부파일을 입력해 주세요."));
    }

    let mut index = TagIndex::default();
    for (id, path) in tag_paths(tx)? {
        index.insert(&id, &path);
    }
    let body = html::body_tags(&nodes, bind_typed_tags);
    let mut tags: Vec<(String, &'static str)> = Vec::new();
    let mut link = |id: String, source: &'static str| {
        if !tags.iter().any(|(t, _)| *t == id) {
            tags.push((id, source));
        }
    };
    for id in body.ids.into_iter().filter(|id| index.path(id).is_some()) {
        link(id, "body");
    }
    for path in &body.paths {
        link(ensure_tag(tx, &mut index, path, at)?, "body");
    }
    for id in payload.tag_ids.iter().filter(|id| index.path(id).is_some()) {
        link(id.clone(), "manual");
    }
    for path in &payload.tag_paths {
        link(ensure_tag(tx, &mut index, path, at)?, "manual");
    }

    let nodes = html::bind_hashtags(nodes, &index, bind_typed_tags);
    let first_filename = attachments.first().map(|a| a.filename.as_str());
    let auto_title = html::auto_title(&nodes, &html::plain_text(&nodes), first_filename)
        .unwrap_or_else(|| fallback_title(created_at));
    let nodes = if bind_typed_tags { html::strip_standalone_hashtags(nodes) } else { nodes };

    let content_html = html::serialize(&nodes);
    let tag_paths: Vec<String> = tags.iter().filter_map(|(id, _)| index.path(id).map(String::from)).collect();
    let hash_attachments: Vec<HashAttachment> = attachments
        .iter()
        .enumerate()
        .map(|(i, a)| HashAttachment { is_inline: a.is_inline, sha256: a.sha256.clone(), sort_order: i as i64 })
        .collect();
    let canonical = canonical_json(custom_title.as_deref(), &content_html, &tag_paths, &hash_attachments);
    Ok(Prepared {
        content_text: html::plain_text(&nodes),
        content_hash: sha256_hex(canonical.as_bytes()),
        custom_title,
        auto_title,
        content_html,
        tags,
        attachments,
    })
}

fn ensure_tag(tx: &Transaction<'_>, index: &mut TagIndex, raw: &str, at: &str) -> AppResult<String> {
    let path = parse_tag_path(raw).map_err(|e| AppError::bad_request("INVALID_TAG_PATH", e))?;
    if let Some(id) = index.id(&path.normalized()) {
        return Ok(id.to_string());
    }
    let mut parent: Option<String> = None;
    let mut display: Vec<String> = Vec::new();
    for (name, normalized) in path.segments.iter().zip(&path.normalized_segments) {
        let existing: Option<(String, String)> = tx
            .query_row(
                "SELECT id, name FROM tags WHERE COALESCE(parent_id, '') = COALESCE(?1, '') AND normalized_name = ?2",
                params![parent, normalized],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (id, name) = match existing {
            Some(found) => found,
            None => {
                let id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO tags (id, parent_id, name, normalized_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                    params![id, parent, name, normalized, at],
                )?;
                (id, name.clone())
            }
        };
        display.push(name);
        index.insert(&id, &display.join("/"));
        parent = Some(id);
    }
    parent.ok_or_else(|| AppError::internal("태그 경로가 비어 있습니다."))
}

fn keep_version(tx: &Transaction<'_>, cur: &Memo, next: &Prepared, force: bool, at: &str) -> AppResult<()> {
    if cur.content_html == next.content_html && cur.custom_title == next.custom_title {
        return Ok(());
    }
    if !force && !is_large_deletion(&cur.content_text, &next.content_text) {
        let since = (Utc::now() - chrono::Duration::seconds(VERSION_INTERVAL_SECS)).to_rfc3339_opts(SecondsFormat::Millis, true);
        let recent: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM memo_versions WHERE memo_id = ?1 AND created_at > ?2)",
            [&cur.id, &since],
            |r| r.get(0),
        )?;
        if recent {
            return Ok(());
        }
    }
    let attachment_ids: Vec<&str> = cur.attachments.iter().map(|a| a.id.as_str()).collect();
    tx.execute(
        "INSERT INTO memo_versions (id, memo_id, revision, title, custom_title, content_html, content_text, attachment_ids, saved_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            Uuid::new_v4().to_string(), cur.id, cur.revision, cur.title, cur.custom_title, cur.content_html,
            cur.content_text, serde_json::to_string(&attachment_ids).map_err(AppError::internal)?, cur.updated_at, at
        ],
    )?;
    tx.execute(
        "DELETE FROM memo_versions WHERE memo_id = ?1 AND id NOT IN
           (SELECT id FROM memo_versions WHERE memo_id = ?1 ORDER BY created_at DESC, revision DESC LIMIT ?2)",
        params![cur.id, MAX_VERSIONS_PER_MEMO],
    )?;
    Ok(())
}

/// 메모도 하위 태그도 없는, 저절로 만들어진 태그를 지운다.
fn cleanup_empty_auto_tags(tx: &Transaction<'_>) -> AppResult<()> {
    for _ in 0..MAX_TAG_DEPTH {
        let deleted = tx.execute(
            "DELETE FROM tags WHERE is_manual = 0
                AND NOT EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.tag_id = tags.id)
                AND NOT EXISTS (SELECT 1 FROM tags c WHERE c.parent_id = tags.id)",
            [],
        )?;
        if deleted == 0 {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
