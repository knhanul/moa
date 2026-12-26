import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import type pg from 'pg';
import { config, REPO_ROOT } from './config.js';
import { createPool } from './db/pool.js';
import { createStorageFromConfig, type StorageProvider } from './storage/index.js';
import { createOcrProvider, type OcrProvider } from './services/ocr.js';
import { createAiProvider, type AiProvider } from './services/ai.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerMemoRoutes } from './routes/memos.js';
import { registerTagRoutes } from './routes/tags.js';
import { registerAttachmentRoutes } from './routes/attachments.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerIngestRoutes } from './routes/ingest.js';
import { registerTransferRoutes } from './routes/transfer.js';
import { registerNuniAuthRoutes } from './routes/nuni-auth.js';
import { NuniIdClient } from './security/nuni-id.js';
import { registerPortalRoutes } from './routes/portal.js';
import { PortalPublisher, type PortalConfig } from './services/portal.js';

export interface BuildAppOptions {
  pool?: pg.Pool;
  storage?: StorageProvider;
  ocrProvider?: OcrProvider;
  aiProvider?: AiProvider;
  logger?: boolean;
  disableRateLimit?: boolean;
  nuniClient?: NuniIdClient;
  portal?: PortalConfig;
}

export interface AppBundle {
  app: FastifyInstance;
  pool: pg.Pool;
  storage: StorageProvider;
  close: () => Promise<void>;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<AppBundle> {
  const ownsPool = !opts.pool;
  const pool = opts.pool ?? createPool();
  const storage = opts.storage ?? createStorageFromConfig();
  const ocrProvider = opts.ocrProvider ?? createOcrProvider();
  const aiProvider = opts.aiProvider ?? createAiProvider(config.aiProvider, config.openclaw);
  const nuniClient = opts.nuniClient ?? new NuniIdClient(config.nuniId);

  const portal = new PortalPublisher(pool, storage, opts.portal ?? config.portal);

  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.isProd ? 'warn' : 'info' },
    trustProxy: config.trustProxy,
    bodyLimit: 10 * 1024 * 1024,
  });

  await app.register(cookie);

  if (!config.isProd) {
    await app.register(cors, {
      origin: [config.appOrigin, 'http://localhost:5173', 'http://127.0.0.1:5173'],
      credentials: true,
    });
  }

  await app.register(multipart, {
    limits: {
      fileSize: Math.max(config.maxUploadMb, config.importMaxZipMb) * 1024 * 1024,
      files: config.maxFilesPerMemo,
    },
  });

  if (!opts.disableRateLimit) {
    await app.register(rateLimit, {
      global: false,
    });
  }

  // Health check endpoint
  app.get('/api/v1/health', async (_req, reply) => {
    try {
      await pool.query('SELECT 1');
      const storageOk = await storage.healthCheck();
      return {
        status: storageOk ? 'ok' : 'degraded',
        db: 'ok',
        storage: storageOk ? 'ok' : 'error',
        storageBackend: storage.backend,
        timestamp: new Date().toISOString(),
      };
    } catch {
      return reply.code(503).send({ status: 'error', db: 'error' });
    }
  });

  // Register API routes
  registerAuthRoutes(app, pool, ocrProvider, aiProvider, nuniClient, portal.available);
  registerNuniAuthRoutes(app, pool, nuniClient);
  registerMemoRoutes(app, pool);
  registerTagRoutes(app, pool);
  registerAttachmentRoutes(app, pool, storage);
  registerSettingsRoutes(app, pool, ocrProvider);
  registerAiRoutes(app, pool, aiProvider);
  registerIngestRoutes(app, pool, storage);
  registerTransferRoutes(app, pool, storage);
  registerPortalRoutes(app, pool, portal);

  // Serve built frontend static assets in same-origin mode
  const webDistDir = path.join(REPO_ROOT, 'apps', 'web', 'dist');
  if (fs.existsSync(webDistDir)) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'NOT_FOUND', message: '요청한 API 경로를 찾을 수 없습니다.' });
      }
      return reply.sendFile('index.html');
    });
  }

  app.setErrorHandler((err, _req, reply) => {
    const e = err as { statusCode?: number; code?: string; message?: string };
    const status = typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
    if (status >= 500) {
      app.log.error(err);
    }
    return reply.code(status).send({
      error: e.code ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST'),
      message: status >= 500 && config.isProd ? '서버 내부 오류가 발생했습니다.' : (e.message ?? '요청 처리 중 오류가 발생했습니다.'),
    });
  });

  return {
    app,
    pool,
    storage,
    close: async () => {
      await app.close();
      await portal.stop();
      if (ownsPool) {
        await pool.end();
      }
    },
  };
}
