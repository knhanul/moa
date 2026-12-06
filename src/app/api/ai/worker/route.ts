import { NextResponse } from "next/server";
import { query } from "@/lib/db";

export async function POST() {
  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json({ processed: 0, reason: "OPENAI_API_KEY not set" });
  }
  const jobs = await query(
    `SELECT j.id, j.user_id, j.memo_id, m.original_text, m.user_intent
     FROM ai_jobs j JOIN memos m ON m.id = j.memo_id
     WHERE j.status = 'pending' ORDER BY j.created_at LIMIT 5`
  );
  let processed = 0;
  for (const job of jobs) {
    await query("UPDATE ai_jobs SET status = 'processing', attempts = attempts + 1 WHERE id = $1", [job.id]);
    try {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || "gpt-4o-mini",
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: "JSON만 반환: {\"title\":\"summary\",\"intent_guess\",\"suggested_tags\":[]}" },
            { role: "user", content: `원문: ${job.original_text || ""}\n저장 이유: ${job.user_intent || ""}` },
          ],
        }),
      });
      if (!res.ok) throw new Error("fail");
      const data = await res.json();
      const parsed = JSON.parse(data.choices?.[0]?.message?.content || "{}");
      await query(
        `INSERT INTO ai_analysis (user_id, memo_id, title, summary, intent_guess, suggested_tags, provider, model)
         VALUES ($1,$2,$3,$4,$5,$6,'openai',$7)
         ON CONFLICT (memo_id) DO UPDATE SET title=EXCLUDED.title, summary=EXCLUDED.summary, intent_guess=EXCLUDED.intent_guess, suggested_tags=EXCLUDED.suggested_tags`,
        [job.user_id, job.memo_id, parsed.title, parsed.summary, parsed.intent_guess, parsed.suggested_tags || [], process.env.OPENAI_MODEL || "gpt-4o-mini"]
      );
      await query("UPDATE ai_jobs SET status = 'succeeded' WHERE id = $1", [job.id]);
      processed++;
    } catch {
      await query("UPDATE ai_jobs SET status = 'failed' WHERE id = $1", [job.id]);
    }
  }
  return NextResponse.json({ processed });
}
