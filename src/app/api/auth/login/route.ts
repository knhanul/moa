import { NextRequest, NextResponse } from "next/server";
import { queryOne } from "@/lib/db";
import { verifyPassword, createSession } from "@/lib/auth";

export async function POST(request: NextRequest) {
  const { email, password } = await request.json();
  if (!email || !password) {
    return NextResponse.json({ error: "이메일과 비밀번호를 입력하세요" }, { status: 400 });
  }
  const user = await queryOne("SELECT id, password_hash FROM users WHERE email = $1", [email]);
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    return NextResponse.json({ error: "이메일 또는 비밀번호가 올바르지 않습니다" }, { status: 401 });
  }
  await createSession(user.id);
  return NextResponse.json({ ok: true });
}
