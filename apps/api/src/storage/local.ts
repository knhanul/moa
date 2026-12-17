import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { StorageProvider } from './types.js';

export class LocalStorageProvider implements StorageProvider {
  readonly backend = 'local' as const;
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolveSafe(key: string): string {
    const clean = key.replace(/^\/+/, '');
    if (clean.includes('..') || path.isAbsolute(clean)) {
      throw new Error('Invalid storage key');
    }
    const resolved = path.resolve(this.rootDir, clean);
    if (!resolved.startsWith(this.rootDir + path.sep) && resolved !== this.rootDir) {
      throw new Error('Storage key escapes root directory');
    }
    return resolved;
  }

  async put(key: string, data: Buffer | Readable): Promise<void> {
    const target = this.resolveSafe(key);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    if (Buffer.isBuffer(data)) {
      await fsp.writeFile(target, data);
    } else {
      await pipeline(data, fs.createWriteStream(target));
    }
  }

  async getStream(key: string): Promise<Readable> {
    const target = this.resolveSafe(key);
    await fsp.access(target, fs.constants.R_OK);
    return fs.createReadStream(target);
  }

  async getBuffer(key: string): Promise<Buffer> {
    const target = this.resolveSafe(key);
    return fsp.readFile(target);
  }

  async delete(key: string): Promise<void> {
    const target = this.resolveSafe(key);
    try {
      await fsp.unlink(target);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    const target = this.resolveSafe(key);
    try {
      await fsp.access(target, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await fsp.mkdir(this.rootDir, { recursive: true });
      await fsp.access(this.rootDir, fs.constants.W_OK | fs.constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }
}
