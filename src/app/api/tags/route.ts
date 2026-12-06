import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const tags = await query("SELECT id, name FROM tags WHERE user_id = $1 ORDER BY name", [user.id]);
  return NextResponse.json({ tags });
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { name, memoId } = await request.json();
  if (!name?.trim()) return NextResponse.json({ error: "name required" }, { status: 400 });
  const tag = await queryOne(
    `INSERT INTO tags (user_id, name) VALUES ($1, $2) ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id, name`,
    [user.id, name.trim()]
  );
  if (memoId && tag) {
    await query("INSERT INTO memo_tags (memo_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [memoId, tag.id]);
  }
  return NextResponse.json({ ok: true, tag });
}
