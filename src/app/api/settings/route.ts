import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await query("INSERT INTO user_ai_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [user.id]);
  const row = await queryOne<{ enabled: boolean; briefing_text: string | null }>(
    "SELECT enabled, briefing_text FROM user_ai_settings WHERE user_id = $1",
    [user.id]
  );
  return NextResponse.json({ autoAnalyze: row?.enabled !== false, briefingText: row?.briefing_text || null });
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { autoAnalyze } = await request.json();
  await query(
    "INSERT INTO user_ai_settings (user_id, enabled) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET enabled = $2",
    [user.id, Boolean(autoAnalyze)]
  );
  return NextResponse.json({ ok: true });
}
