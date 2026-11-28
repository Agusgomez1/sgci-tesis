import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { join } from 'node:path';
import express, { Router } from 'express';
import type { Express } from 'express';
import { ConfigurationError } from '../config.ts';

export function readListenerConfig(env: NodeJS.ProcessEnv) {
  const fields = ['HTTPS_CERT_FILE', 'HTTPS_KEY_FILE', 'WEB_DIST_DIR'] as const;
  const invalid: string[] = fields.filter(field => env[field] !== undefined &&
    (!env[field]?.trim() || /[\r\n\0]/.test(env[field] ?? '')));
  if (Boolean(env.HTTPS_CERT_FILE) !== Boolean(env.HTTPS_KEY_FILE)) invalid.push('HTTPS_CERT_FILE', 'HTTPS_KEY_FILE');
  if (env.WEB_DIST_DIR && ((!env.HTTPS_CERT_FILE && !env.AUTH_TRUSTED_PROXY) || env.NODE_ENV !== 'production')) invalid.push('WEB_DIST_DIR');
  if (env.HTTPS_CERT_FILE && env.AUTH_TRUSTED_PROXY) invalid.push('AUTH_TRUSTED_PROXY');
  if (invalid.length) throw new ConfigurationError([...new Set(invalid)]);
  return { certFile: env.HTTPS_CERT_FILE, keyFile: env.HTTPS_KEY_FILE, webDirectory: env.WEB_DIST_DIR };
}

export async function createWebRoutes(directory: string | undefined): Promise<Router | undefined> {
  if (!directory) return undefined;
  const root = await realpath(directory);
  if (!(await stat(join(root, 'index.html'))).isFile() || !(await stat(join(root, 'assets'))).isDirectory()) {
    throw new ConfigurationError(['WEB_DIST_DIR']);
  }
  const router = Router();
  // Only the built entry point and assets are public, never an arbitrary root file.
  router.get(['/', '/index.html'], (_req, res) => res.sendFile(join(root, 'index.html')));
  router.use('/assets', express.static(join(root, 'assets'), { dotfiles: 'deny', index: false, redirect: false }));
  return router;
}

export async function createListener(app: Express, config: ReturnType<typeof readListenerConfig>) {
  if (!config.certFile || !config.keyFile) return httpServer(app);
  const [cert, key] = await Promise.all([readFile(config.certFile), readFile(config.keyFile)]);
  return httpsServer({ cert, key, minVersion: 'TLSv1.2' }, app);
}
