import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { text, intent } = await request.json();
  const rows = await query(
    "INSERT INTO memos (user_id, original_text, user_intent, source) VALUES ($1, $2, $3, 'web') RETURNING id",
    [user.id, text || null, intent || null]
  );
  return NextResponse.json({ ok: true, id: rows[0].id });
}
