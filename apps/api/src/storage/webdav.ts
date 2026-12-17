import path from 'node:path';
import { Readable } from 'node:stream';
import { createClient, type WebDAVClient } from 'webdav';
import type { StorageProvider } from './types.js';

export interface WebDAVConfig {
  url: string;
  username?: string;
  password?: string;
  basePath?: string;
}

export class WebDAVStorageProvider implements StorageProvider {
  readonly backend = 'webdav' as const;
  private readonly client: WebDAVClient;
  private readonly basePath: string;

  constructor(cfg: WebDAVConfig) {
    if (!cfg.url) {
      throw new Error('WEBDAV_URL is required when STORAGE_BACKEND=webdav');
    }
    this.client = createClient(cfg.url, {
      username: cfg.username || undefined,
      password: cfg.password || undefined,
    });
    this.basePath = '/' + (cfg.basePath ?? '/nuni-moa').replace(/^\/+|\/+$/g, '');
  }

  private resolveKey(key: string): string {
    const clean = key.replace(/^\/+/, '');
    if (clean.includes('..')) throw new Error('Invalid storage key');
    return path.posix.join(this.basePath, clean);
  }

  private async ensureParentDir(remotePath: string): Promise<void> {
    const dir = path.posix.dirname(remotePath);
    if (dir === '/' || dir === '.') return;
    const parts = dir.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current += `/${part}`;
      const ok = await this.client.exists(current).catch(() => false);
      if (!ok) {
        try {
          await this.client.createDirectory(current);
        } catch {
          // Ignore 405 Method Not Allowed if created concurrently
        }
      }
    }
  }

  async put(key: string, data: Buffer | Readable): Promise<void> {
    const remotePath = this.resolveKey(key);
    await this.ensureParentDir(remotePath);
    if (Buffer.isBuffer(data)) {
      await this.client.putFileContents(remotePath, data, { overwrite: true });
    } else {
      const chunks: Buffer[] = [];
      for await (const chunk of data) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      await this.client.putFileContents(remotePath, Buffer.concat(chunks), { overwrite: true });
    }
  }

  async getStream(key: string): Promise<Readable> {
    const remotePath = this.resolveKey(key);
    return this.client.createReadStream(remotePath) as unknown as Readable;
  }

  async getBuffer(key: string): Promise<Buffer> {
    const remotePath = this.resolveKey(key);
    const data = await this.client.getFileContents(remotePath, { format: 'binary' });
    if (Buffer.isBuffer(data)) return data;
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    return Buffer.from(String(data));
  }

  async delete(key: string): Promise<void> {
    const remotePath = this.resolveKey(key);
    try {
      await this.client.deleteFile(remotePath);
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      if (status !== 404) throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    const remotePath = this.resolveKey(key);
    return Boolean(await this.client.exists(remotePath));
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.ensureParentDir(`${this.basePath}/.keep`);
      return await this.client.exists(this.basePath);
    } catch {
      return false;
    }
  }
}
