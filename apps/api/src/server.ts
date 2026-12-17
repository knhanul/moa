import fs from 'node:fs/promises';
import { config } from './config.js';
import { buildApp } from './app.js';
import { cleanupExpiredAttachments } from './services/attachments.js';

async function main() {
  if (config.storageBackend === 'local') {
    await fs.mkdir(config.storageLocalDir, { recursive: true });
  }
  await fs.mkdir(config.storageTempDir, { recursive: true });

  const { app, pool, storage, close } = await buildApp();

  // Periodic cleanup of expired temporary attachments & idempotency keys
  const cleanupTimer = setInterval(() => {
    cleanupExpiredAttachments(pool, storage).catch(() => {});
    pool.query('DELETE FROM idempotency_keys WHERE expires_at < now()').catch(() => {});
    pool.query('DELETE FROM sessions WHERE expires_at < now()').catch(() => {});
    pool.query('DELETE FROM pending_shares WHERE expires_at < now()').catch(() => {});
  }, 60 * 60 * 1000);
  cleanupTimer.unref();

  const shutdown = async () => {
    clearInterval(cleanupTimer);
    await close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`NUNI MOA 2.0 API listening on http://${config.host}:${config.port}`);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
