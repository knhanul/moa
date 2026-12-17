import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebDAVStorageProvider } from '../apps/api/src/storage/webdav.js';

/**
 * Minimal in-memory WebDAV server (PUT/GET/HEAD/DELETE/MKCOL/PROPFIND) for real local verification.
 */
function createMockWebDavServer() {
  const files = new Map<string, Buffer>();
  const dirs = new Set<string>(['/']);
  let failNextPut = false;

  const server = http.createServer(async (req, res) => {
    const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]!).replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';

    if (method === 'MKCOL') {
      dirs.add(urlPath);
      res.writeHead(201);
      res.end();
      return;
    }

    if (method === 'PUT') {
      if (failNextPut) {
        failNextPut = false;
        res.writeHead(503);
        res.end('Simulated NAS failure');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      files.set(urlPath, Buffer.concat(chunks));
      res.writeHead(201);
      res.end();
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      const data = files.get(urlPath);
      if (!data) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length) });
      res.end(method === 'HEAD' ? undefined : data);
      return;
    }

    if (method === 'PROPFIND') {
      const exists = dirs.has(urlPath) || files.has(urlPath);
      if (!exists) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(207, { 'Content-Type': 'application/xml' });
      res.end(`<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>${urlPath}</d:href><d:propstat><d:prop><d:resourcetype>${dirs.has(urlPath) ? '<d:collection/>' : ''}</d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`);
      return;
    }

    if (method === 'DELETE') {
      if (files.delete(urlPath) || dirs.delete(urlPath)) {
        res.writeHead(204);
        res.end();
      } else {
        res.writeHead(404);
        res.end();
      }
      return;
    }

    res.writeHead(405);
    res.end();
  });

  return {
    server,
    setFailNextPut: (v: boolean) => {
      failNextPut = v;
    },
  };
}

describe('WebDAVStorageProvider (local mock WebDAV)', () => {
  const mock = createMockWebDavServer();
  let baseUrl = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      mock.server.listen(0, '127.0.0.1', () => {
        const addr = mock.server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  });

  it('performs put, exists, getBuffer, getStream, delete, and recovers after transient error', async () => {
    const provider = new WebDAVStorageProvider({ url: baseUrl, basePath: '/moa-test' });
    const payload = Buffer.from('안녕하세요 WebDAV 테스트!', 'utf8');

    // Simulate transient NAS failure on first PUT, then retry succeeds
    mock.setFailNextPut(true);
    await expect(provider.put('u1/ab/file1.txt', payload)).rejects.toThrow();

    await provider.put('u1/ab/file1.txt', payload);
    expect(await provider.exists('u1/ab/file1.txt')).toBe(true);

    const downloaded = await provider.getBuffer('u1/ab/file1.txt');
    expect(downloaded.toString('utf8')).toBe('안녕하세요 WebDAV 테스트!');

    const stream = await provider.getStream('u1/ab/file1.txt');
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(Buffer.from(c));
    expect(Buffer.concat(chunks).equals(payload)).toBe(true);

    await provider.delete('u1/ab/file1.txt');
    expect(await provider.exists('u1/ab/file1.txt')).toBe(false);
  });
});
