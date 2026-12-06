import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [tags, categories, projects] = await Promise.all([
    query("SELECT id, name FROM tags WHERE user_id = $1 ORDER BY name", [user.id]),
    query("SELECT id, name FROM categories WHERE user_id = $1 ORDER BY name", [user.id]),
    query("SELECT id, name FROM projects WHERE user_id = $1 ORDER BY name", [user.id]),
  ]);
  return NextResponse.json({ tags, categories, projects });
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { kind, name } = await request.json();
  const clean = String(name || "").trim().slice(0, 40);
  if (!clean || !["tag", "category", "project"].includes(kind)) {
    return NextResponse.json({ error: "이름을 입력하세요." }, { status: 400 });
  }
  const table = kind === "tag" ? "tags" : kind === "category" ? "categories" : "projects";
  const existing = await queryOne(
    `SELECT id FROM ${table} WHERE user_id = $1 AND lower(name) = lower($2)`,
    [user.id, clean]
  );
  if (!existing) await query(`INSERT INTO ${table} (user_id, name) VALUES ($1, $2)`, [user.id, clean]);
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  const id = url.searchParams.get("id");
  if (!id || !kind) return NextResponse.json({ error: "id required" }, { status: 400 });
  if (kind === "tag") await query("DELETE FROM tags WHERE id = $1 AND user_id = $2", [id, user.id]);
  else if (kind === "category") {
    await query("UPDATE memos SET category_id = NULL WHERE category_id = $1 AND user_id = $2", [id, user.id]);
    await query("DELETE FROM categories WHERE id = $1 AND user_id = $2", [id, user.id]);
  } else if (kind === "project") {
    await query("UPDATE memos SET project_id = NULL WHERE project_id = $1 AND user_id = $2", [id, user.id]);
    await query("DELETE FROM projects WHERE id = $1 AND user_id = $2", [id, user.id]);
  }
  return NextResponse.json({ ok: true });
}
