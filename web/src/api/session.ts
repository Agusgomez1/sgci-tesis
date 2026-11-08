import { readApiBase } from '../config.ts';
import { requestJson } from './http.ts';
import type { RequestOptions, RequestResult } from './http.ts';

export interface SessionUser {
  userId: string;
  username: string;
  displayName: string;
  role: 'ADMINISTRADOR' | 'CAJERO';
  channel: 'WEB';
  expiresAt: string;
}
export type SessionResult = { kind: 'authenticated'; user: SessionUser } | Exclude<RequestResult, { kind: 'data' }>;
export interface SessionApi {
  verify: (signal: AbortSignal) => Promise<SessionResult>;
  login: (username: string, password: string, signal: AbortSignal) => Promise<SessionResult>;
  logout: (signal: AbortSignal) => Promise<SessionResult>;
}

export function readSessionBase(value: unknown, origin: string): string {
  const base = readApiBase(value);
  const url = new URL(base || '/', origin);
  if (url.origin !== origin) throw new Error('El acceso requiere una API en el mismo origen de la Web.');
  return url.pathname.replace(/\/$/, '');
}

function parseSession(result: RequestResult): SessionResult {
  if (result.kind !== 'data') return result;
  const value = result.value as { user?: Partial<SessionUser> } | null;
  const user = value?.user;
  if (!user || typeof user.userId !== 'string' || !user.userId ||
      typeof user.username !== 'string' || !user.username || typeof user.displayName !== 'string' || !user.displayName ||
      !['ADMINISTRADOR', 'CAJERO'].includes(user.role ?? '') || user.channel !== 'WEB' ||
      typeof user.expiresAt !== 'string' || !Number.isFinite(Date.parse(user.expiresAt)) || Date.parse(user.expiresAt) <= Date.now()) {
    return { kind: 'invalid-response' };
  }
  // Copy only the public contract; never retain arbitrary fields returned by a server.
  return { kind: 'authenticated', user: {
    userId: user.userId, username: user.username, displayName: user.displayName,
    role: user.role as SessionUser['role'], channel: 'WEB', expiresAt: user.expiresAt,
  } };
}

export function createSessionApi(base: string, options: Omit<RequestOptions, 'signal'> = {}): SessionApi {
  const request = async (path: string, signal: AbortSignal, body?: unknown, logout = false) => parseSession(await requestJson(
    `${base}/auth/${path}`, { credentials: 'same-origin', method: body === undefined && !logout ? 'GET' : 'POST',
      ...(body === undefined ? {} : { body }), noContent: logout }, { ...options, signal },
  ));
  return {
    verify: signal => request('session', signal),
    login: (username, password, signal) => request('web/login', signal, { username, password }),
    logout: signal => request('logout', signal, undefined, true),
  };
}
