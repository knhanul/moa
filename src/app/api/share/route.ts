import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "로그인 필요" }, { status: 401 });
  const formData = await request.formData();
  const text = (formData.get("text") as string) || "";
  const url = (formData.get("url") as string) || "";
  const originalText = [text, url].filter(Boolean).join("\n") || null;
  const rows = await query(
    "INSERT INTO memos (user_id, original_text, source, source_url) VALUES ($1, $2, 'pwa', $3) RETURNING id",
    [user.id, originalText, url || null]
  );
  return NextResponse.json({ ok: true, memoId: rows[0].id });
}
