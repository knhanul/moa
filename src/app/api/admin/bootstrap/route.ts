import { NextRequest, NextResponse } from "next/server";
import { query, queryOne } from "@/lib/db";
import { hashPassword } from "@/lib/auth";

export async function POST(request: NextRequest) {
  const secret = process.env.BOOTSTRAP_SECRET;
  if (!secret) return NextResponse.json({ error: "BOOTSTRAP_SECRET not set" }, { status: 500 });
  const body = await request.json();
  if (body.secret !== secret) return NextResponse.json({ error: "Invalid secret" }, { status: 401 });
  if (!body.email || !body.password || body.password.length < 8) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const existing = await queryOne("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
  if (existing) return NextResponse.json({ error: "Admin exists" }, { status: 403 });
  const hash = await hashPassword(body.password);
  const rows = await query(
    "INSERT INTO users (email, password_hash, display_name, role) VALUES ($1, $2, $3, 'admin') RETURNING id",
    [body.email, hash, body.email.split("@")[0]]
  );
  return NextResponse.json({ ok: true, userId: rows[0].id });
}
