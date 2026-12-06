import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import crypto from "crypto";

export async function POST() {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
  const code = crypto.randomBytes(6).toString("hex");
  const codeHash = crypto.createHash("sha256").update(code).digest("hex");
  const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await query("INSERT INTO invite_codes (code_hash, created_by, expires_at) VALUES ($1, $2, $3)", [codeHash, user.id, expires.toISOString()]);
  return NextResponse.json({ ok: true, code, expiresAt: expires.toISOString() });
}
