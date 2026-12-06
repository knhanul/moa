import { NextResponse } from "next/server";
import { experimentalAnalyze, isExperimentalAiEnabled } from "@/lib/experimental-ai";

export async function POST(request: Request) {
  if (!isExperimentalAiEnabled()) {
    return NextResponse.json({
      error: "Experimental AI disabled. Set EXPERIMENTAL_AI_ENABLED=true",
      warning: "Personal experiment only. May violate ToS.",
    }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  if (!body.text) return NextResponse.json({ error: "text required" }, { status: 400 });

  const result = await experimentalAnalyze({ text: body.text, provider: body.provider });
  return NextResponse.json({ ok: true, experimental: true, result });
}
