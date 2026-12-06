import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import crypto from "crypto";

export async function POST() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const token = crypto.randomBytes(24).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expires = new Date(Date.now() + 10 * 60 * 1000);
  await query("INSERT INTO link_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)", [user.id, tokenHash, expires.toISOString()]);
  const bot = process.env.TELEGRAM_BOT_USERNAME || "your_bot";
  return NextResponse.json({ ok: true, deepLink: `https://t.me/${bot}?start=${token}`, expiresAt: expires.toISOString() });
}
