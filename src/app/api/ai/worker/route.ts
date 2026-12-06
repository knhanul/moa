import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { analyzeMemo } from "@/lib/analyze";

export async function POST() {
  const jobs = await query<{ id: string; user_id: string; memo_id: string }>(
    `SELECT id, user_id, memo_id FROM ai_jobs WHERE status = 'pending' ORDER BY created_at LIMIT 5`
  );
  let processed = 0;
  for (const job of jobs) {
    await query("UPDATE ai_jobs SET status = 'processing', attempts = attempts + 1 WHERE id = $1", [job.id]);
    const result = await analyzeMemo(job.user_id, job.memo_id);
    if (result.ok) processed += 1;
  }
  return NextResponse.json({ processed });
}
