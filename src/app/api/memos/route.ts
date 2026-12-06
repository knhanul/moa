import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";
import { analyzeMemo } from "@/lib/analyze";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";
const MAX_FILE_SIZE = 20 * 1024 * 1024;
const PURPOSES = new Set(["idea", "reference", "task", "purchase", "plan", "study", "keep", "unclear"]);
const SOURCES = new Set(["web", "share", "telegram"]);

function cleanTag(raw: string) {
  return raw.replace(/^#/, "").trim().slice(0, 40);
}

async function attachTags(userId: string, memoId: string, names: string[]) {
  const seen = new Set<string>();
  for (const raw of names) {
    const name = cleanTag(raw);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const existing = await queryOne<{ id: string }>(
      "SELECT id FROM tags WHERE user_id = $1 AND lower(name) = lower($2)",
      [userId, name]
    );
    const tagId = existing?.id || (await query<{ id: string }>("INSERT INTO tags (user_id, name) VALUES ($1, $2) RETURNING id", [userId, name]))[0].id;
    await query(
      "INSERT INTO memo_tags (memo_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [memoId, tagId]
    );
  }
}

async function loadMemo(userId: string, id: string) {
  const rows = await query(
    `SELECT m.id, m.original_text, m.user_intent, m.display_title, m.source, m.source_url,
            m.review_state, m.utilization_state, m.user_purposes, m.category_id, m.project_id,
            c.name AS category_name, p.name AS project_name,
            m.created_at, m.updated_at, m.deleted_at,
            a.title AS ai_title, a.summary AS ai_summary, a.intent_guess, a.intent_basis, a.intent_status,
            a.purposes AS ai_purposes, a.suggested_tags, a.category_suggestion,
            (SELECT j.status FROM ai_jobs j WHERE j.memo_id = m.id ORDER BY j.created_at DESC LIMIT 1) AS job_status,
            (SELECT count(*)::int FROM attachments x WHERE x.memo_id = m.id) AS attachment_count
     FROM memos m
     LEFT JOIN ai_analysis a ON a.memo_id = m.id AND a.user_id = m.user_id
     LEFT JOIN categories c ON c.id = m.category_id AND c.user_id = m.user_id
     LEFT JOIN projects p ON p.id = m.project_id AND p.user_id = m.user_id
     WHERE m.user_id = $1 AND m.id = $2`,
    [userId, id]
  );
  const memo = rows[0];
  if (!memo) return null;
  const tags = await query("SELECT t.name FROM memo_tags mt JOIN tags t ON t.id = mt.tag_id WHERE mt.memo_id = $1", [id]);
  return { ...memo, tags: tags.map((t: { name: string }) => t.name) };
}

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (id) {
    const memo = await loadMemo(user.id, id);
    if (!memo) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ memo });
  }
  const view = url.searchParams.get("view") || "all";
  const q = (url.searchParams.get("q") || "").trim().slice(0, 80);
  const source = url.searchParams.get("source") || "";
  const purpose = url.searchParams.get("purpose") || "";
  const tag = url.searchParams.get("tag") || "";
  const params: unknown[] = [user.id];
  const where = ["m.user_id = $1"];
  if (view === "trash") where.push("m.deleted_at IS NOT NULL");
  else where.push("m.deleted_at IS NULL");
  if (view === "review") where.push("m.review_state = 'needs_review'");
  if (SOURCES.has(source)) {
    params.push(source);
    where.push(`m.source = $${params.length}`);
  }
  if (tag) {
    params.push(tag.toLowerCase());
    where.push(`EXISTS (SELECT 1 FROM memo_tags mt JOIN tags t ON t.id = mt.tag_id WHERE mt.memo_id = m.id AND lower(t.name) = $${params.length})`);
  }
  if (PURPOSES.has(purpose)) {
    params.push(`%${purpose}%`);
    const i = params.length;
    where.push(`(coalesce(m.user_purposes,'') ILIKE $${i} OR (m.user_purposes IS NULL AND coalesce(a.purposes,'') ILIKE $${i}))`);
  }
  if (q) {
    params.push(`%${q.replace(/[%_]/g, "")}%`);
    const i = params.length;
    where.push(`(
      coalesce(m.original_text,'') ILIKE $${i}
      OR coalesce(m.user_intent,'') ILIKE $${i}
      OR coalesce(m.display_title,'') ILIKE $${i}
      OR coalesce(a.title,'') ILIKE $${i}
      OR coalesce(a.summary,'') ILIKE $${i}
      OR EXISTS (SELECT 1 FROM memo_tags mt JOIN tags t ON t.id = mt.tag_id WHERE mt.memo_id = m.id AND t.name ILIKE $${i})
    )`);
  }
  const memos = await query(
    `SELECT m.id, m.original_text, m.user_intent, m.display_title, m.source, m.review_state, m.utilization_state,
            m.created_at, a.title AS ai_title, a.summary AS ai_summary,
            (SELECT count(*)::int FROM attachments x WHERE x.memo_id = m.id) AS attachment_count
     FROM memos m
     LEFT JOIN ai_analysis a ON a.memo_id = m.id AND a.user_id = m.user_id
     WHERE ${where.join(" AND ")}
     ORDER BY m.created_at DESC LIMIT 120`,
    params
  );
  const tagRows = await query(
    `SELECT mt.memo_id, t.name FROM memo_tags mt JOIN tags t ON t.id = mt.tag_id
     WHERE t.user_id = $1`,
    [user.id]
  );
  const byMemo = new Map<string, string[]>();
  for (const row of tagRows as { memo_id: string; name: string }[]) {
    const list = byMemo.get(row.memo_id) || [];
    list.push(row.name);
    byMemo.set(row.memo_id, list);
  }
  return NextResponse.json({
    memos: memos.map((m: { id: string }) => ({ ...m, tags: byMemo.get(m.id) || [] })),
  });
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = request.headers.get("content-type") || "";
  let text = "";
  let intent = "";
  let source = "web";
  let sourceUrl = "";
  let tags: string[] = [];
  const files: File[] = [];

  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    text = String(formData.get("text") || "");
    intent = String(formData.get("intent") || "");
    source = String(formData.get("source") || "web");
    sourceUrl = String(formData.get("url") || "");
    tags = String(formData.get("tags") || "").split(",").map(cleanTag).filter(Boolean);
    for (const file of formData.getAll("files")) {
      if (file instanceof File) files.push(file);
    }
  } else {
    const body = await request.json();
    text = String(body.text || "");
    intent = String(body.intent || "");
    source = String(body.source || "web");
    sourceUrl = String(body.url || "");
    tags = Array.isArray(body.tags) ? body.tags.map((t: string) => cleanTag(String(t))) : [];
  }

  text = text.trim().slice(0, 20000);
  intent = intent.trim().slice(0, 500);
  const url = /^https?:\/\//i.test(sourceUrl) && sourceUrl.length <= 2000 ? sourceUrl : null;
  if (!SOURCES.has(source)) source = "web";
  const hashTags = (text.match(/#([^\s#]{1,40})/g) || []).map(cleanTag);
  if (!text && !url && files.length === 0) {
    return NextResponse.json({ error: "내용이나 첨부, 주소가 필요합니다." }, { status: 400 });
  }
  const original = [text, url].filter(Boolean).join("\n\n") || null;
  const rows = await query<{ id: string }>(
    "INSERT INTO memos (user_id, original_text, user_intent, source, source_url) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [user.id, original, intent || null, source, url]
  );
  const memoId = rows[0].id;
  if (files.length) {
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    for (const file of files) {
      if (file.size === 0 || file.size > MAX_FILE_SIZE) continue;
      const buffer = Buffer.from(await file.arrayBuffer());
      const attachmentId = crypto.randomUUID();
      const ext = (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "bin";
      const storageKey = `${user.id}/${memoId}/${attachmentId}.${ext}`;
      const fullPath = path.join(UPLOAD_DIR, storageKey);
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, buffer);
      await query(
        "INSERT INTO attachments (user_id, memo_id, storage_key, mime, bytes, original_name) VALUES ($1,$2,$3,$4,$5,$6)",
        [user.id, memoId, storageKey, file.type || "application/octet-stream", file.size, file.name]
      );
    }
  }
  await attachTags(user.id, memoId, [...tags, ...hashTags]);
  await analyzeMemo(user.id, memoId);
  const memo = await loadMemo(user.id, memoId);
  return NextResponse.json({ ok: true, id: memoId, memo });
}

export async function PATCH(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json();
  const id = String(body.id || "");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const existing = await queryOne("SELECT id FROM memos WHERE id = $1 AND user_id = $2", [id, user.id]);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (body.deleted === true) {
    await query("UPDATE memos SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL", [id, user.id]);
    return NextResponse.json({ ok: true, memo: await loadMemo(user.id, id) });
  }
  if (body.deleted === false) {
    await query("UPDATE memos SET deleted_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2", [id, user.id]);
    return NextResponse.json({ ok: true, memo: await loadMemo(user.id, id) });
  }
  if (body.purge === true) {
    await query("DELETE FROM memos WHERE id = $1 AND user_id = $2 AND deleted_at IS NOT NULL", [id, user.id]);
    return NextResponse.json({ ok: true });
  }

  const current = await loadMemo(user.id, id);
  if (!current || current.deleted_at) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const text = body.text !== undefined ? String(body.text).trim().slice(0, 20000) : current.original_text;
  const intent = body.intent !== undefined ? String(body.intent).trim().slice(0, 500) : current.user_intent;
  const title = body.displayTitle !== undefined ? String(body.displayTitle).trim().slice(0, 80) : current.display_title;
  const review = ["none", "needs_review", "reviewed"].includes(body.reviewState) ? body.reviewState : current.review_state;
  const use = ["unused", "active", "used", "archived"].includes(body.utilizationState) ? body.utilizationState : current.utilization_state;
  const purposes = body.userPurposes !== undefined
    ? String(body.userPurposes).split(",").map((p: string) => p.trim()).filter((p: string) => PURPOSES.has(p)).join(",")
    : current.user_purposes;
  let categoryId = body.categoryId === undefined ? current.category_id : body.categoryId || null;
  let projectId = body.projectId === undefined ? current.project_id : body.projectId || null;
  if (categoryId) {
    const ok = await queryOne("SELECT id FROM categories WHERE id = $1 AND user_id = $2", [categoryId, user.id]);
    if (!ok) categoryId = null;
  }
  if (projectId) {
    const ok = await queryOne("SELECT id FROM projects WHERE id = $1 AND user_id = $2", [projectId, user.id]);
    if (!ok) projectId = null;
  }
  await query(
    `UPDATE memos SET original_text=$1, user_intent=$2, display_title=$3, review_state=$4, utilization_state=$5,
      user_purposes=$6, category_id=$7, project_id=$8, updated_at=NOW()
     WHERE id=$9 AND user_id=$10`,
    [text || null, intent || null, title || null, review || "none", use || "unused", purposes || null, categoryId, projectId, id, user.id]
  );
  if (Array.isArray(body.tags)) {
    await query("DELETE FROM memo_tags WHERE memo_id = $1", [id]);
    await attachTags(user.id, id, body.tags.map((t: string) => String(t)));
  }
  if (body.confirmIntent === true) {
    const row = await queryOne<{ intent_guess: string | null; user_intent: string | null }>(
      "SELECT a.intent_guess, m.user_intent FROM memos m LEFT JOIN ai_analysis a ON a.memo_id = m.id WHERE m.id = $1 AND m.user_id = $2",
      [id, user.id]
    );
    const nextIntent = row?.user_intent?.trim() ? row.user_intent : row?.intent_guess;
    await query("UPDATE ai_analysis SET intent_status = 'user_confirmed' WHERE memo_id = $1 AND user_id = $2", [id, user.id]);
    await query("UPDATE memos SET user_intent = $1, review_state = 'reviewed', updated_at = NOW() WHERE id = $2 AND user_id = $3", [nextIntent, id, user.id]);
  }
  if (body.acceptTag) {
    await attachTags(user.id, id, [String(body.acceptTag)]);
  }
  if (body.acceptCategory) {
    const name = cleanTag(String(body.acceptCategory));
    if (name) {
      const existing = await queryOne<{ id: string }>("SELECT id FROM categories WHERE user_id = $1 AND lower(name) = lower($2)", [user.id, name]);
      const category = existing?.id || (await query<{ id: string }>("INSERT INTO categories (user_id, name) VALUES ($1, $2) RETURNING id", [user.id, name]))[0].id;
      await query("UPDATE memos SET category_id = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3", [category, id, user.id]);
    }
  }
  return NextResponse.json({ ok: true, memo: await loadMemo(user.id, id) });
}

export async function DELETE(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const existing = await queryOne("SELECT id FROM memos WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL", [id, user.id]);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await query("UPDATE memos SET deleted_at = NOW() WHERE id = $1 AND user_id = $2", [id, user.id]);
  return NextResponse.json({ ok: true });
}
