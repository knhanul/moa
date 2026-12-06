import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";
const MAX_FILE_SIZE = 20 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const text = (formData.get("text") as string) || "";
    const intent = (formData.get("intent") as string) || "";
    const files = formData.getAll("files") as File[];

    const rows = await query(
      "INSERT INTO memos (user_id, original_text, user_intent, source) VALUES ($1, $2, $3, 'web') RETURNING id",
      [user.id, text || null, intent || null]
    );
    const memoId = rows[0].id;
    await fs.mkdir(UPLOAD_DIR, { recursive: true });

    for (const file of files) {
      if (!(file instanceof File) || file.size === 0 || file.size > MAX_FILE_SIZE) continue;
      const buffer = Buffer.from(await file.arrayBuffer());
      const attachmentId = crypto.randomUUID();
      const ext = (file.name.split(".").pop() || "bin").toLowerCase();
      const storageKey = `${user.id}/${memoId}/${attachmentId}.${ext}`;
      const fullPath = path.join(UPLOAD_DIR, storageKey);
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, buffer);
      await query(
        "INSERT INTO attachments (user_id, memo_id, storage_key, mime, bytes, original_name) VALUES ($1,$2,$3,$4,$5,$6)",
        [user.id, memoId, storageKey, file.type || "application/octet-stream", file.size, file.name]
      );
    }
    return NextResponse.json({ ok: true, id: memoId });
  }

  const body = await request.json();
  const rows = await query(
    "INSERT INTO memos (user_id, original_text, user_intent, source) VALUES ($1, $2, $3, 'web') RETURNING id",
    [user.id, body.text || null, body.intent || null]
  );
  return NextResponse.json({ ok: true, id: rows[0].id });
}

export async function PATCH(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, text, intent } = await request.json();
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const existing = await queryOne("SELECT id FROM memos WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL", [id, user.id]);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await query("UPDATE memos SET original_text = $1, user_intent = $2, updated_at = NOW() WHERE id = $3 AND user_id = $4", [text ?? null, intent ?? null, id, user.id]);
  return NextResponse.json({ ok: true });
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
