import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

dotenv.config({ path: path.join(REPO_ROOT, '.env') });

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return raw === 'true' || raw === '1';
}

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  isProd: process.env.NODE_ENV === 'production',
  port: intEnv('PORT', 3000),
  host: process.env.HOST ?? '0.0.0.0',
  appOrigin: process.env.APP_ORIGIN ?? 'http://localhost:5173',
  trustProxy: boolEnv('TRUST_PROXY', false),

  databaseUrl:
    process.env.DATABASE_URL ??
    'postgresql://nuni_moa:change_me_local_dev_only@localhost:5432/nuni_moa_dev',

  sessionCookieName: process.env.SESSION_COOKIE_NAME ?? 'nuni_moa_sid',
  sessionTtlDays: intEnv('SESSION_TTL_DAYS', 30),
  cookieSecure: boolEnv('COOKIE_SECURE', process.env.NODE_ENV === 'production'),
  loginRateLimitMax: intEnv('LOGIN_RATE_LIMIT_MAX', 10),
  loginRateLimitWindowMs: intEnv('LOGIN_RATE_LIMIT_WINDOW_MS', 60_000),

  storageBackend: (process.env.STORAGE_BACKEND === 'webdav' ? 'webdav' : 'local') as
    | 'local'
    | 'webdav',
  storageLocalDir: path.resolve(REPO_ROOT, process.env.STORAGE_LOCAL_DIR ?? './data/uploads'),
  storageTempDir: path.resolve(REPO_ROOT, process.env.STORAGE_TEMP_DIR ?? './data/tmp'),
  maxUploadMb: intEnv('MAX_UPLOAD_MB', 25),
  maxFilesPerMemo: intEnv('MAX_FILES_PER_MEMO', 20),

  webdavUrl: process.env.WEBDAV_URL ?? '',
  webdavUsername: process.env.WEBDAV_USERNAME ?? '',
  webdavPassword: process.env.WEBDAV_PASSWORD ?? '',
  webdavBasePath: process.env.WEBDAV_BASE_PATH ?? '/nuni-moa',

  ocrProvider: process.env.OCR_PROVIDER ?? 'none',
  aiProvider: process.env.AI_PROVIDER ?? 'none',

  // AI_PROVIDER=openclaw 일 때만 쓴다. 주소나 토큰이 없으면 AI 기능은 꺼짐
  openclaw: {
    url: (process.env.OPENCLAW_URL || '').trim().replace(/\/+$/, ''),
    token: (process.env.OPENCLAW_TOKEN || '').trim(),
    agent: (process.env.OPENCLAW_AGENT || 'moa').trim(),
    timeoutMs: intEnv('OPENCLAW_TIMEOUT_MS', 55_000),
  },

  exportMaxZipMb: intEnv('EXPORT_MAX_ZIP_MB', 100),
  importMaxZipMb: intEnv('IMPORT_MAX_ZIP_MB', 200),
  importMaxEntries: intEnv('IMPORT_MAX_ENTRIES', 5000),

  // 누니 포탈에 게시 — PORTAL_KEY_SECRET(32자 이상)이 없으면 꺼짐
  portal: {
    url: (process.env.PORTAL_URL || 'https://www.nuni.co.kr').trim().replace(/\/+$/, ''),
    keySecret: (process.env.PORTAL_KEY_SECRET || '').trim(),
  },

  // 누니 ID(id.nuni.co.kr) 카카오 로그인 — 클라이언트 ID/시크릿이 없으면 꺼짐
  nuniId: {
    issuer: (process.env.NUNI_ID_ISSUER || 'https://id.nuni.co.kr').trim().replace(/\/+$/, ''),
    clientId: (process.env.NUNI_ID_CLIENT_ID || '').trim(),
    clientSecret: (process.env.NUNI_ID_CLIENT_SECRET || '').trim(),
    redirectUri: (
      process.env.NUNI_ID_REDIRECT_URI || `${(process.env.APP_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '')}/auth/nuni/callback`
    ).trim(),
    postLogoutUri: (
      process.env.NUNI_ID_POST_LOGOUT_URI || `${(process.env.APP_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '')}/`
    ).trim(),
    brand: (process.env.NUNI_ID_BRAND || 'nuni').trim(),
    idpHint: (process.env.NUNI_ID_IDP_HINT || 'kakao').trim(),
    logoutSso: (process.env.NUNI_ID_LOGOUT_SSO || '1') !== '0',
  },
};
