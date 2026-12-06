import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const counts = await queryOne<{ total: string; needs: string; week: string; ideas: string }>(
    `SELECT
       count(*) AS total,
       count(*) FILTER (WHERE review_state = 'needs_review') AS needs,
       count(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') AS week,
       count(*) FILTER (WHERE utilization_state = 'unused' AND (
         coalesce(user_purposes,'') LIKE '%idea%'
         OR EXISTS (SELECT 1 FROM ai_analysis a WHERE a.memo_id = memos.id AND coalesce(a.purposes,'') LIKE '%idea%')
       )) AS ideas
     FROM memos WHERE user_id = $1 AND deleted_at IS NULL`,
    [user.id]
  );
  const recent = await query(
    `SELECT m.id, coalesce(nullif(m.display_title,''), nullif(a.title,''), left(coalesce(m.original_text,'첨부'), 42)) AS title
     FROM memos m LEFT JOIN ai_analysis a ON a.memo_id = m.id
     WHERE m.user_id = $1 AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 8`,
    [user.id]
  );
  return NextResponse.json({
    total: Number(counts?.total || 0),
    needsReview: Number(counts?.needs || 0),
    week: Number(counts?.week || 0),
    unusedIdeas: Number(counts?.ideas || 0),
    recent,
  });
}

export async function POST() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const rows = await query<{ title: string; summary: string | null }>(
    `SELECT coalesce(nullif(m.display_title,''), nullif(a.title,''), left(coalesce(m.original_text,''), 60)) AS title, a.summary
     FROM memos m LEFT JOIN ai_analysis a ON a.memo_id = m.id AND a.user_id = m.user_id
     WHERE m.user_id = $1 AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 12`,
    [user.id]
  );
  if (!rows.length) return NextResponse.json({ error: "묶을 메모가 없습니다." }, { status: 400 });
  const key = process.env.XAI_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) return NextResponse.json({ error: "AI를 사용할 수 없습니다." }, { status: 503 });
  const xai = Boolean(process.env.XAI_API_KEY);
  const res = await fetch(xai ? "https://api.x.ai/v1/chat/completions" : "https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: xai ? "grok-4.5" : process.env.OPENAI_MODEL || "gpt-4o-mini",
      temperature: 0.3,
      max_tokens: 400,
      messages: [
        { role: "system", content: "주어진 메모 목록만 근거로 한국어 5문장 이내로 브리핑한다. 없는 내용은 만들지 않는다." },
        { role: "user", content: rows.map((r, i) => `${i + 1}. ${r.title}${r.summary ? ` — ${r.summary}` : ""}`).join("\n").slice(0, 4000) },
      ],
    }),
  });
  if (!res.ok) return NextResponse.json({ error: "브리핑을 만들지 못했습니다." }, { status: 502 });
  const data = await res.json();
  const text = String(data.choices?.[0]?.message?.content || "").trim().slice(0, 1200);
  if (!text) return NextResponse.json({ error: "브리핑이 비어 있습니다." }, { status: 502 });
  await query(
    `INSERT INTO user_ai_settings (user_id, briefing_text, briefing_at) VALUES ($1, $2, NOW())
     ON CONFLICT (user_id) DO UPDATE SET briefing_text = $2, briefing_at = NOW()`,
    [user.id, text]
  );
  return NextResponse.json({ ok: true, text });
}
