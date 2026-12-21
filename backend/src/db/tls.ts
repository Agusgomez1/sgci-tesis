import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { checkServerIdentity, TLSSocket } from 'node:tls';
import type { Client, Pool } from 'pg';
import { ConfigurationError } from '../config.ts';

// pg_stat_ssl describes the database-side connection, not necessarily the client TLS session.
export function assertClientTls(client: Client, host: string | undefined, endpoint?: string): void {
  const socket = client.connection.stream;
  // pg retains the options object here even though @types/pg declares Client.ssl as boolean.
  const ssl: unknown = client.ssl;
  if (!host || client.host !== host || !ssl || typeof ssl !== 'object' ||
      !('rejectUnauthorized' in ssl) || ssl.rejectUnauthorized !== true ||
      (endpoint !== undefined && createHash('sha256').update(host).digest('hex') !== endpoint) ||
      !(socket instanceof TLSSocket) || socket.destroyed || socket.encrypted !== true || socket.authorized !== true ||
      (!isIP(host) && socket.servername !== host) || checkServerIdentity(host, socket.getPeerCertificate())) {
    throw new ConfigurationError(['PGSSLMODE (TLS)']);
  }
}

export async function verifyPoolTls(pool: Pool, host: string | undefined, endpoint?: string): Promise<void> {
  const client = await pool.connect();
  let verified = false;
  try {
    assertClientTls(client, host, endpoint);
    verified = true;
  } finally {
    client.release(!verified);
  }
}
