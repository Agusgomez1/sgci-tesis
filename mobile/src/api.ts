export interface User {
  userId: string; username: string; displayName: string;
  role: 'ADMINISTRADOR' | 'CAJERO'; channel: 'MOBILE'; expiresAt: string;
}
export type Result =
  | { kind: 'session'; user: User; token?: string }
  | { kind: 'empty' | 'unavailable' | 'invalid' }
  | { kind: 'http'; status: number };
export interface SessionApi {
  login(username: string, password: string): Promise<Result>;
  verify(token: string): Promise<Result>;
  logout(token: string): Promise<Result>;
}
export const validToken = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function parseSession(value: unknown, login: boolean): Result {
  const data = value as { user?: Partial<User>; sessionToken?: unknown } | null;
  const user = data?.user;
  if (!user || typeof user.userId !== 'string' || !user.userId || typeof user.username !== 'string' || !user.username ||
      typeof user.displayName !== 'string' || !user.displayName || !['CAJERO', 'ADMINISTRADOR'].includes(user.role ?? '') ||
      user.channel !== 'MOBILE' || typeof user.expiresAt !== 'string' || !Number.isFinite(Date.parse(user.expiresAt)) ||
      Date.parse(user.expiresAt) <= Date.now() || (login && !validToken(data?.sessionToken))) return { kind: 'invalid' };
  return { kind: 'session', user: {
    userId: user.userId, username: user.username, displayName: user.displayName,
    role: user.role as User['role'], channel: 'MOBILE', expiresAt: user.expiresAt,
  }, ...(login ? { token: data!.sessionToken as string } : {}) };
}

export function createSessionApi(base: string, fetcher: typeof fetch = fetch, timeoutMs = 8000): SessionApi {
  async function request(path: string, token?: string, body?: unknown): Promise<Result> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(`${base}/auth/${path}`, {
        method: path === 'session' ? 'GET' : 'POST', signal: controller.signal,
        credentials: 'omit', redirect: 'error', cache: 'no-store',
        headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) return { kind: 'http', status: response.status };
      if (path === 'logout') return { kind: response.status === 204 ? 'empty' : 'invalid' };
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return { kind: 'invalid' };
      return parseSession(JSON.parse(await response.text()), path === 'mobile/login');
    } catch { return { kind: 'unavailable' }; }
    finally { clearTimeout(timeout); }
  }
  return {
    login: (username, password) => request('mobile/login', undefined, { username, password }),
    verify: token => request('session', token),
    logout: token => request('logout', token),
  };
}
