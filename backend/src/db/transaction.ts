import type { Pool, PoolClient } from 'pg';

/** All statements in work must use this client. No provider calls or automatic retries. */
export async function withTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  const connectionFailed = () => { discard = true; };
  client.on('error', connectionFailed);
  try {
    await client.query('BEGIN');
    const result = await work(client);
    if (discard) throw new Error('Se perdió la conexión de la transacción.');
    const commit = await client.query('COMMIT');
    if (commit.command !== 'COMMIT') throw new Error('La transacción no se confirmó.');
    return result;
  } catch (error: unknown) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.removeListener('error', connectionFailed);
    client.release(discard);
  }
}
