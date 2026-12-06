import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";
const MAX_FILE_SIZE = 20 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/share?error=login", request.url));

  try {
    const formData = await request.formData();
    const title = (formData.get("title") as string) || "";
    const text = (formData.get("text") as string) || "";
    const url = (formData.get("url") as string) || "";
    const files = formData.getAll("media") as File[];
    const originalText = [title, text, url].filter(Boolean).join("\n\n") || null;
    if (!originalText && files.length === 0) {
      return NextResponse.redirect(new URL("/share?error=empty", request.url));
    }

    const rows = await query(
      "INSERT INTO memos (user_id, original_text, source, source_url) VALUES ($1, $2, 'pwa', $3) RETURNING id",
      [user.id, originalText, url || null]
    );
    const memoId = rows[0].id;
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    let savedFiles = 0;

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
      savedFiles++;
    }

    const params = new URLSearchParams({ ok: "1", memoId, files: String(savedFiles) });
    return NextResponse.redirect(new URL(`/share?${params.toString()}`, request.url));
  } catch (error) {
    console.error("Share error:", error);
    return NextResponse.redirect(new URL("/share?error=server", request.url));
  }
}
