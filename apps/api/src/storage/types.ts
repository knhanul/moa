import type { Readable } from 'node:stream';

export interface StorageProvider {
  readonly backend: 'local' | 'webdav';
  put(key: string, data: Buffer | Readable, mimeType?: string): Promise<void>;
  getStream(key: string): Promise<Readable>;
  getBuffer(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  healthCheck(): Promise<boolean>;
}
