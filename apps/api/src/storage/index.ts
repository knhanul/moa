import { config } from '../config.js';
import { LocalStorageProvider } from './local.js';
import { WebDAVStorageProvider } from './webdav.js';
import type { StorageProvider } from './types.js';

export type { StorageProvider } from './types.js';
export { LocalStorageProvider } from './local.js';
export { WebDAVStorageProvider } from './webdav.js';

export function createStorageFromConfig(): StorageProvider {
  if (config.storageBackend === 'webdav') {
    return new WebDAVStorageProvider({
      url: config.webdavUrl,
      username: config.webdavUsername,
      password: config.webdavPassword,
      basePath: config.webdavBasePath,
    });
  }
  return new LocalStorageProvider(config.storageLocalDir);
}
