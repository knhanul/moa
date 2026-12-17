import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

const systemChrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) =>
  fs.existsSync(p),
);

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  retries: 0,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000',
    headless: true,
    launchOptions: systemChrome ? { executablePath: systemChrome, args: ['--no-sandbox'] } : undefined,
    viewport: { width: 1280, height: 800 },
  },
  reporter: [['list']],
});
