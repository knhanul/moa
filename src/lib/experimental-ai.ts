/**
 * EXPERIMENTAL: Playwright browser automation for personal use only.
 *
 * WARNING: Likely violates ToS, very fragile, requires logged-in browser profile.
 * Not for production.
 */

export type ExperimentalProvider = "grok" | "chatgpt" | "claude";

const PROVIDER_URLS: Record<ExperimentalProvider, string> = {
  grok: "https://grok.com",
  chatgpt: "https://chatgpt.com",
  claude: "https://claude.ai/new",
};

export async function experimentalAnalyze(options: {
  text: string;
  provider?: ExperimentalProvider;
  timeoutMs?: number;
}): Promise<string | null> {
  const provider = (options.provider || process.env.EXPERIMENTAL_AI_PROVIDER) as ExperimentalProvider;
  if (!provider || !PROVIDER_URLS[provider]) return null;
  if (process.env.EXPERIMENTAL_AI_ENABLED !== "true") return null;

  if (process.env.EXPERIMENTAL_AI_MOCK === "true") {
    return JSON.stringify({
      title: "실험용 제목",
      summary: "MOCK 모드 응답",
      intent: { status: "inferred", guess: "실험", basis: "mock" },
      suggested_tags: ["실험"],
    });
  }

  const userDataDir = process.env.EXPERIMENTAL_BROWSER_USER_DATA_DIR;
  if (!userDataDir) {
    console.error("[experimental-ai] EXPERIMENTAL_BROWSER_USER_DATA_DIR required");
    return null;
  }

  let browser: any;
  try {
    const { chromium } = await import("playwright");
    browser = await chromium.launchPersistentContext(userDataDir, {
      headless: process.env.EXPERIMENTAL_AI_HEADLESS !== "false",
      args: ["--disable-blink-features=AutomationControlled"],
      viewport: { width: 1280, height: 800 },
    });

    const page = browser.pages()[0] || (await browser.newPage());
    await page.goto(PROVIDER_URLS[provider], { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(3000);

    const inputSelectors = [
      'textarea[placeholder*="Message"]',
      'textarea[placeholder*="메시지"]',
      'div[contenteditable="true"]',
      "textarea",
    ];

    let inputFound = false;
    for (const sel of inputSelectors) {
      const el = await page.$(sel);
      if (el) {
        await el.click();
        await el.fill(options.text);
        inputFound = true;
        break;
      }
    }

    if (!inputFound) {
      console.error("[experimental-ai] Input box not found");
      return null;
    }

    await page.keyboard.press("Enter");
    await page.waitForTimeout(options.timeoutMs || 15000);

    const responseText = await page.evaluate(() => {
      const candidates = Array.from(
        document.querySelectorAll(
          '[data-message-author-role="assistant"], .markdown, .prose, [class*="message"], [class*="response"]'
        )
      );
      const last = candidates[candidates.length - 1] as HTMLElement | undefined;
      return last?.innerText?.trim() || null;
    });

    return responseText;
  } catch (err) {
    console.error("[experimental-ai] Error:", err);
    return null;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

export function isExperimentalAiEnabled(): boolean {
  return process.env.EXPERIMENTAL_AI_ENABLED === "true";
}
