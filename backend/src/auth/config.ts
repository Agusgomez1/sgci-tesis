import { isIP } from 'node:net';
import { ConfigurationError } from '../config.ts';

export interface AuthConfig {
  readonly webOrigin: string;
  readonly secureCookies: boolean;
  readonly trustedProxy: string | undefined;
  readonly idleMs: number;
  readonly lifetimeMs: number;
  readonly failureLimit: number;
  readonly windowMs: number;
  readonly blockMs: number;
}

export function readAuthConfig(env: NodeJS.ProcessEnv): AuthConfig {
  const invalid: string[] = [];
  if (!['development', 'test', 'production'].includes(env.NODE_ENV ?? '')) invalid.push('NODE_ENV');
  const production = env.NODE_ENV === 'production';
  let webOrigin = '';
  try {
    const url = new URL(env.AUTH_WEB_ORIGIN ?? '');
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
        !['http:', 'https:'].includes(url.protocol) || (production && url.protocol !== 'https:')) throw new Error();
    webOrigin = url.origin;
  } catch { invalid.push('AUTH_WEB_ORIGIN'); }
  const trustedProxy = env.AUTH_TRUSTED_PROXY;
  if (trustedProxy !== undefined && isIP(trustedProxy) === 0) invalid.push('AUTH_TRUSTED_PROXY');
  const integer = (key: string, fallback: number, max: number) => {
    const raw = env[key] ?? String(fallback);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < 1 || value > max) invalid.push(key);
    return value;
  };
  const idleMs = integer('AUTH_IDLE_MINUTES', 30, 480) * 60000;
  const lifetimeMs = integer('AUTH_LIFETIME_MINUTES', 480, 1440) * 60000;
  const failureLimit = integer('AUTH_MAX_FAILURES', 5, 100);
  const windowMs = integer('AUTH_WINDOW_MINUTES', 15, 1440) * 60000;
  const blockMs = integer('AUTH_BLOCK_MINUTES', 15, 1440) * 60000;
  if (idleMs > lifetimeMs) invalid.push('AUTH_IDLE_MINUTES');
  if (invalid.length) throw new ConfigurationError(invalid);
  return Object.freeze({ webOrigin, secureCookies: production, trustedProxy, idleMs, lifetimeMs,
    failureLimit, windowMs, blockMs });
}
