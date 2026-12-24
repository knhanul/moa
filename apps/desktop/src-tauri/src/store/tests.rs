use super::*;

const PNG: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 3, 0, 0, 0, 2, 8,
    6, 0, 0, 0,
];

fn uuid() -> String {
    Uuid::new_v4().to_string()
}

fn open() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    (dir, store)
}

fn input(memo_id: &str, revision: Option<i64>, html: &str) -> SaveInput {
    SaveInput {
        memo_id: memo_id.into(),
        revision,
        payload: MemoPayload { content_html: html.into(), ..Default::default() },
        save_id: uuid(),
        autosave: false,
        keep_version: false,
    }
}

fn count(store: &Store, table: &str) -> i64 {
    store.conn().query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
}

#[test]
fn korean_text_survives_reopening_the_database() {
    let dir = tempfile::tempdir().unwrap();
    let id = uuid();
    let store_id = {
        let store = Store::open(dir.path()).unwrap();
        store.save_memo(&input(&id, None, "<p>안녕하세요, 포스트잇!</p>")).unwrap();
        store.store_id().unwrap()
    };
    let store = Store::open(dir.path()).unwrap();
    let memo = store.load_memo(&id).unwrap().unwrap();
    assert_eq!(memo.content_html, "<p>안녕하세요, 포스트잇!</p>");
    assert_eq!((memo.title.as_str(), memo.revision), ("안녕하세요, 포스트잇!", 1));
    assert_eq!(store.store_id().unwrap(), store_id);
}

#[test]
fn a_repeated_request_is_applied_once_and_an_old_one_is_refused() {
    let (_dir, store) = open();
    let id = uuid();
    let create = input(&id, None, "<p>하나</p>");
    store.save_memo(&create).unwrap();
    assert_eq!(store.save_memo(&create).unwrap().revision, 1);

    let update = input(&id, Some(1), "<p>둘</p>");
    assert_eq!(store.save_memo(&update).unwrap().revision, 2);
    assert_eq!(store.save_memo(&update).unwrap().revision, 2);

    let err = store.save_memo(&input(&id, Some(1), "<p>옛 창</p>")).unwrap_err();
    assert_eq!((err.status, err.code), (409, "CONFLICT"));
    assert_eq!(err.payload.unwrap().current.content_html, "<p>둘</p>");
    let err = store.save_memo(&input(&id, None, "<p>또 만들기</p>")).unwrap_err();
    assert_eq!(err.code, "CONFLICT");
    assert_eq!(count(&store, "memos"), 1);
}

#[test]
fn saving_the_same_content_does_not_grow_anything() {
    let (_dir, store) = open();
    let id = uuid();
    store.save_memo(&input(&id, None, "<p>그대로</p>")).unwrap();
    assert_eq!(store.save_memo(&input(&id, Some(1), "<p>그대로</p>")).unwrap().revision, 1);
    assert_eq!(count(&store, "memo_versions"), 0);
}

#[test]
fn empty_memos_are_not_stored() {
    let (_dir, store) = open();
    let err = store.save_memo(&input(&uuid(), None, "<p></p><p><br></p>")).unwrap_err();
    assert_eq!((err.status, err.code), (400, "EMPTY_MEMO"));
    assert_eq!(count(&store, "memos"), 0);
}

#[test]
fn typed_hashtags_become_folders_only_when_the_person_is_done() {
    let (_dir, store) = open();
    let id = uuid();
    let mut typing = input(&id, None, "<p>회의 #업무/회의</p>");
    typing.autosave = true;
    assert!(store.save_memo(&typing).unwrap().tags.is_empty());

    let memo = store.save_memo(&input(&id, Some(1), "<p>회의 #업무/회의</p>")).unwrap();
    assert_eq!(memo.tags.len(), 1);
    assert_eq!((memo.tags[0].full_path.as_str(), memo.tags[0].source.as_str()), ("업무/회의", "body"));
    assert!(memo.content_html.contains(&format!("data-tag-id=\"{}\"", memo.tags[0].id)));
    assert_eq!(store.search_tags("회").unwrap()[0].full_path, "업무/회의");

    // 태그를 떼면 저절로 만들어진 폴더도 함께 사라진다.
    assert!(store.save_memo(&input(&id, Some(2), "<p>회의</p>")).unwrap().tags.is_empty());
    assert_eq!(count(&store, "tags"), 0);
}

#[test]
fn attachments_are_stored_as_files_and_kept_after_removal() {
    let (_dir, store) = open();
    let att = store.add_attachment("캡처.png", "", PNG).unwrap();
    assert_eq!((att.mime_type.as_str(), att.width, att.height), ("image/png", Some(3), Some(2)));
    let path = store.attachment_path(&att.storage_key);
    assert_eq!(fs::read(&path).unwrap(), PNG);

    let id = uuid();
    let html = format!("<img data-attachment-id=\"{}\" src=\"blob:x\"><img data-attachment-id=\"{}\">", att.id, uuid());
    let memo = store.save_memo(&input(&id, None, &html)).unwrap();
    assert_eq!(memo.content_html, format!("<img data-attachment-id=\"{}\">", att.id));
    assert_eq!(memo.title, "캡처.png");
    assert!(memo.attachments[0].is_inline);

    let memo = store.save_memo(&input(&id, Some(1), "<p>사진 뺌</p>")).unwrap();
    assert!(memo.attachments.is_empty());
    assert!(path.exists());
    assert!(store.attachment(&att.id).unwrap().is_some());
    assert!(store.attachment("../../moa.db").unwrap().is_none());
}

#[test]
fn versions_are_kept_sparingly_but_always_before_a_large_deletion() {
    let (_dir, store) = open();
    let id = uuid();
    let long = format!("<p>{}</p>", "긴 글입니다. ".repeat(10));
    store.save_memo(&input(&id, None, "<p>처음</p>")).unwrap();
    for (rev, text) in [(1, "처음 하나"), (2, "처음 하나 둘"), (3, "처음 하나 둘 셋")] {
        store.save_memo(&input(&id, Some(rev), &format!("<p>{text}</p>"))).unwrap();
    }
    assert_eq!(count(&store, "memo_versions"), 1);
    store.save_memo(&input(&id, Some(4), &long)).unwrap();
    store.save_memo(&input(&id, Some(5), "<p>지움</p>")).unwrap();
    assert_eq!(count(&store, "memo_versions"), 2);
    let mut forced = input(&id, Some(6), "<p>지움!</p>");
    forced.keep_version = true;
    store.save_memo(&forced).unwrap();
    assert_eq!(count(&store, "memo_versions"), 3);
}

#[test]
fn trash_closes_the_note_and_restore_brings_the_memo_back() {
    let (_dir, store) = open();
    let id = uuid();
    store.save_memo(&input(&id, None, "<p>버릴 메모</p>")).unwrap();
    store.put_note_view(&id, &NoteView::default()).unwrap();
    assert_eq!(store.open_notes().unwrap(), vec![id.clone()]);
    store.trash_memo(&id).unwrap();
    assert!(store.open_notes().unwrap().is_empty());
    assert!(store.list_memos("", false, 10).unwrap().is_empty());
    assert_eq!(store.list_memos("버릴", true, 10).unwrap().len(), 1);
    store.restore_memo(&id).unwrap();
    assert_eq!(store.list_memos("", false, 10).unwrap().len(), 1);
}

#[test]
fn list_searches_partial_korean_tags_and_filenames() {
    let (_dir, store) = open();
    let att = store.add_attachment("견적서_최종.pdf", "application/pdf", b"%PDF-1").unwrap();
    let mut with_file = input(&uuid(), None, "<p>첨부 100% 확인</p>");
    with_file.payload.attachment_ids = vec![att.id];
    store.save_memo(&with_file).unwrap();
    store.save_memo(&input(&uuid(), None, "<p>장보기 목록</p><p>우유 #생활/마트 사기</p>")).unwrap();
    let titles = |q: &str| -> Vec<String> {
        store.list_memos(q, false, 10).unwrap().into_iter().map(|m| m.title).collect()
    };
    assert_eq!(titles("보기"), ["장보기 목록"]);
    assert_eq!(titles("마트 우유"), ["장보기 목록"]);
    assert_eq!(titles("견적"), ["첨부 100% 확인"]);
    assert_eq!(titles("0%"), ["첨부 100% 확인"]);
    assert!(titles("없는말").is_empty());
    assert_eq!(store.list_memos("장보기", false, 10).unwrap()[0].snippet, "우유 사기");
}

#[test]
fn note_views_are_only_kept_for_stored_memos() {
    let (_dir, store) = open();
    let id = uuid();
    let mut view = NoteView { x: Some(-1500), y: Some(40), ..Default::default() };
    store.put_note_view(&id, &view).unwrap();
    assert!(store.note_view(&id).unwrap().is_none());
    store.save_memo(&input(&id, None, "<p>글</p>")).unwrap();
    view.apply(&NoteViewPatch { color: Some("pink".into()), opacity: Some(0.01), font_size: Some(99), pinned: Some(true) });
    store.put_note_view(&id, &view).unwrap();
    let kept = store.note_view(&id).unwrap().unwrap();
    assert_eq!(kept, view);
    assert_eq!((kept.color.as_str(), kept.opacity, kept.font_size, kept.pinned), ("pink", 0.3, 28, true));
}

#[test]
fn drafts_live_outside_the_database() {
    let (_dir, store) = open();
    let id = uuid();
    let draft = Draft {
        memo_id: id.clone(),
        payload: MemoPayload { content_html: "<p>못 저장한 글</p>".into(), ..Default::default() },
        base_revision: None,
        updated_at: now(),
    };
    store.put_draft(&draft).unwrap();
    assert_eq!(store.draft_ids(), vec![id.clone()]);
    assert_eq!(store.draft(&id).unwrap().unwrap().payload, draft.payload);
    store.delete_draft(&id).unwrap();
    store.delete_draft(&id).unwrap();
    assert!(store.draft(&id).unwrap().is_none());
    assert!(store.draft("../moa").is_err());
}

#[test]
fn moving_the_data_verifies_the_copy_and_leaves_the_original() {
    let (dir, store) = open();
    let id = uuid();
    let att = store.add_attachment("a.png", "", PNG).unwrap();
    store.save_memo(&input(&id, None, &format!("<p>옮길 글</p><img data-attachment-id=\"{}\">", att.id))).unwrap();

    let other = tempfile::tempdir().unwrap();
    let target = other.path().join("새 위치");
    drop(store.copy_to(&target).unwrap());
    let moved = Store::open(&target).unwrap();
    assert_eq!(moved.store_id().unwrap(), store.store_id().unwrap());
    assert_eq!(moved.load_memo(&id).unwrap().unwrap().attachments.len(), 1);
    assert!(store.load_memo(&id).unwrap().is_some());

    assert_eq!(store.copy_to(&target).unwrap_err().code, "NOT_EMPTY");
    assert_eq!(store.copy_to(&dir.path().join("안쪽")).unwrap_err().code, "INSIDE");

    // 원본 첨부가 망가졌으면 옮기지 않고, 만들던 사본을 치운다.
    fs::write(store.attachment_path(&att.storage_key), b"broken").unwrap();
    let broken = other.path().join("실패");
    assert_eq!(store.copy_to(&broken).unwrap_err().status, 503);
    assert!(!broken.exists());
}

#[test]
fn an_interrupted_transaction_leaves_the_previous_content() {
    let (dir, store) = open();
    let id = uuid();
    store.save_memo(&input(&id, None, "<p>확정된 글</p>")).unwrap();
    // 저장 도중 꺼진 것과 같다: 커밋하지 않은 연결을 그대로 버린다.
    {
        let raw = Connection::open(dir.path().join(DB_FILE)).unwrap();
        raw.execute_batch("BEGIN IMMEDIATE; UPDATE memos SET content_html = '반쯤 쓴 글';").unwrap();
    }
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.load_memo(&id).unwrap().unwrap().content_html, "<p>확정된 글</p>");
}

#[test]
fn data_from_a_newer_version_is_not_opened() {
    let (dir, store) = open();
    store.conn().pragma_update(None, "user_version", 99).unwrap();
    drop(store);
    assert_eq!(Store::open(dir.path()).err().unwrap().code, "NEWER_DATA");
}
