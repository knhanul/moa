/**
 * EXPERIMENTAL: Browser-based AI adapter for personal use only.
 *
 * WARNING: Against most ToS, fragile, requires logged-in browser session.
 * Not for production.
 */

export type ExperimentalProvider = "grok" | "chatgpt" | "claude";

export async function experimentalAnalyze(options: {
  text: string;
  provider?: ExperimentalProvider;
}): Promise<string | null> {
  const provider = options.provider || (process.env.EXPERIMENTAL_AI_PROVIDER as ExperimentalProvider);
  if (!provider || process.env.EXPERIMENTAL_AI_ENABLED !== "true") {
    return null;
  }

  if (process.env.EXPERIMENTAL_AI_MOCK === "true") {
    return JSON.stringify({
      title: "실험용 제목",
      summary: "브라우저 자동화 스켈레톤 응답",
      intent: { status: "inferred", guess: "실험", basis: "mock" },
      suggested_tags: ["실험"],
    });
  }

  // Real Playwright implementation would go here.
  // See comments in local file for outline.
  console.log(`[experimental-ai] ${provider}:`, options.text.slice(0, 80));
  return null;
}

export function isExperimentalAiEnabled(): boolean {
  return process.env.EXPERIMENTAL_AI_ENABLED === "true";
}
