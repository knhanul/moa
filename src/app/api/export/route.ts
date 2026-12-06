import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [memos, tags, analysis] = await Promise.all([
    query(
      `SELECT id, original_text, user_intent, display_title, source, source_url, review_state, utilization_state, user_purposes, created_at, deleted_at
       FROM memos WHERE user_id = $1 ORDER BY created_at DESC`,
      [user.id]
    ),
    query(
      `SELECT mt.memo_id, t.name FROM memo_tags mt JOIN tags t ON t.id = mt.tag_id WHERE t.user_id = $1`,
      [user.id]
    ),
    query(
      `SELECT memo_id, title, summary, intent_guess, intent_status, purposes, suggested_tags FROM ai_analysis WHERE user_id = $1`,
      [user.id]
    ),
  ]);
  return NextResponse.json({ exportedAt: new Date().toISOString(), memos, tags, analysis });
}
