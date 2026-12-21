import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../db/transaction.ts';
import { HttpError } from '../http/errors.ts';
import type { AuthConfig } from './config.ts';
import { normalizeUsername } from './identity.ts';
import type { Channel, Principal, Role } from './identity.ts';
import { dummyPasswordHash, hashPassword, verifyPassword } from './password.ts';

interface SessionUser {
  id: string; username: string; display_name: string; role: Role;
  active: boolean; session_version: number;
}
interface User extends SessionUser { password_hash: string }
interface Session {
  user_version: number; channel: Channel;
  last_seen_at: Date; expires_at: Date; revoked_at: Date | null;
}
interface Limit { key: string; failures: Date[]; blocked_until: Date | null }
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const now = async (client: PoolClient): Promise<Date> =>
  (await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now;

export function normalizeIp(ip: string): string {
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) === 6) return new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  throw new HttpError('INVALID_INPUT');
}

function principal(user: SessionUser, channel: Channel, expiresAt: Date): Principal {
  return Object.freeze({ userId: user.id, username: user.username, displayName: user.display_name,
    role: user.role, channel, expiresAt });
}

export class AuthService {
  readonly pool: Pool;
  readonly config: AuthConfig;
  constructor(pool: Pool, config: AuthConfig) { this.pool = pool; this.config = config; }

  async login(usernameInput: unknown, password: unknown, ipInput: string, channel: Channel) {
    const username = normalizeUsername(usernameInput);
    if (typeof password !== 'string' || password.length === 0 || [...password].length > 128 ||
        password.includes('\0') || !['WEB', 'MOBILE'].includes(channel)) throw new HttpError('INVALID_INPUT');
    const ip = normalizeIp(ipInput);
    // Fixed lock ordering across the two independent counters prevents deadlocks.
    const keys = [`account:${digest(username)}`, `ip:${digest(ip)}`];
    const result = await withTransaction(this.pool, async client => {
      const limits: Limit[] = [];
      for (const key of keys) {
        await client.query('INSERT INTO sgci.login_limits (key) VALUES ($1) ON CONFLICT DO NOTHING', [key]);
        limits.push((await client.query<Limit>('SELECT * FROM sgci.login_limits WHERE key = $1 FOR UPDATE', [key])).rows[0]!);
      }
      let time = await now(client);
      if (limits.some(limit => limit.blocked_until && limit.blocked_until > time)) return { error: 'AUTH_THROTTLED' } as const;
      const user = (await client.query<User>('SELECT * FROM sgci.users WHERE username = $1 FOR SHARE', [username])).rows[0];
      const matches = await verifyPassword(password, user?.password_hash ?? dummyPasswordHash);
      time = await now(client);
      if (!user?.active || !matches) {
        let blocked = false;
        for (const limit of limits) {
          const failures = limit.failures.filter(date => date.getTime() > time.getTime() - this.config.windowMs);
          failures.push(time);
          const until = failures.length >= this.config.failureLimit ? new Date(time.getTime() + this.config.blockMs) : null;
          blocked ||= until !== null;
          await client.query('UPDATE sgci.login_limits SET failures = $2, blocked_until = $3 WHERE key = $1',
            [limit.key, failures.slice(-this.config.failureLimit), until]);
        }
        return { error: blocked ? 'AUTH_THROTTLED' : 'AUTH_FAILED' } as const;
      }
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(time.getTime() + this.config.lifetimeMs);
      await client.query(`INSERT INTO sgci.sessions
        (token_hash, user_id, user_version, channel, created_at, last_seen_at, expires_at)
        VALUES ($1, $2, $3, $4, $5, $5, $6)`,
      [digest(token), user.id, user.session_version, channel, time, expiresAt]);
      return { token, principal: principal(user, channel, expiresAt) };
    });
    // Throw after commit so failed attempts remain persisted.
    if ('error' in result) throw new HttpError(result.error);
    return result;
  }

  async authenticate(token: string, channel: Channel, logout = false, passive = false): Promise<Principal> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError('UNAUTHENTICATED');
    return withTransaction(this.pool, async client => {
      const hash = digest(token);
      // User first, then session: consistent with password reset/deactivation in later increments.
      const user = (await client.query<SessionUser>(`SELECT u.id, u.username, u.display_name, u.role, u.active, u.session_version
        FROM sgci.users u JOIN sgci.sessions s ON s.user_id = u.id
        WHERE s.token_hash = $1 FOR SHARE OF u`, [hash])).rows[0];
      const session = (await client.query<Session>(`SELECT user_version, channel, last_seen_at, expires_at, revoked_at
        FROM sgci.sessions WHERE token_hash = $1 FOR UPDATE`, [hash])).rows[0];
      const time = await now(client);
      if (!user?.active || !session || session.revoked_at || session.channel !== channel ||
          session.user_version !== user.session_version || session.expires_at <= time ||
          session.last_seen_at.getTime() + this.config.idleMs <= time.getTime()) throw new HttpError('UNAUTHENTICATED');
      if (logout || !passive) await client.query(logout
        ? 'UPDATE sgci.sessions SET revoked_at = $2 WHERE token_hash = $1'
        : 'UPDATE sgci.sessions SET last_seen_at = $2 WHERE token_hash = $1', [hash, time]);
      return principal(user, channel, session.expires_at);
    });
  }
}

export async function createInitialAdministrator(pool: Pool, usernameInput: unknown, displayName: unknown, password: string) {
  const username = normalizeUsername(usernameInput);
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.length > 120 || /[\r\n\0]/.test(displayName)) {
    throw new HttpError('INVALID_INPUT');
  }
  const hash = await hashPassword(password);
  await withTransaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(746711)');
    if ((await client.query("SELECT 1 FROM sgci.users WHERE role = 'ADMINISTRADOR'")).rowCount) {
      throw new Error('El Administrador inicial ya existe.');
    }
    await client.query(`INSERT INTO sgci.users (id, username, display_name, password_hash, role)
      VALUES ($1, $2, $3, $4, 'ADMINISTRADOR')`, [randomUUID(), username, displayName.trim(), hash]);
  });
}
