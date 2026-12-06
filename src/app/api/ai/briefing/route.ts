import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const items = await query(
    `SELECT m.id, m.original_text, m.created_at, a.title, a.summary
     FROM memos m LEFT JOIN ai_analysis a ON a.memo_id = m.id
     WHERE m.user_id = $1 AND m.deleted_at IS NULL
     ORDER BY m.created_at DESC LIMIT 10`,
    [user.id]
  );
  const briefing = items.map((m: any) => `- ${m.title || (m.original_text || "").slice(0, 40)}`).join("\n");
  return NextResponse.json({ ok: true, count: items.length, briefing: briefing || "없음", items });
}
