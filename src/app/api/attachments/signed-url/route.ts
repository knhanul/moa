import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { queryOne } from "@/lib/db";
import fs from "fs/promises";
import path from "path";

const UPLOAD_DIR = process.env.UPLOAD_DIR || "/data/uploads";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const storageKey = new URL(request.url).searchParams.get("key");
  if (!storageKey || !storageKey.startsWith(`${user.id}/`)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const att = await queryOne("SELECT id FROM attachments WHERE user_id = $1 AND storage_key = $2", [user.id, storageKey]);
  if (!att) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const fullPath = path.join(UPLOAD_DIR, storageKey);
  try {
    const data = await fs.readFile(fullPath);
    return new NextResponse(data, { headers: { "Content-Type": "application/octet-stream" } });
  } catch {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
}
