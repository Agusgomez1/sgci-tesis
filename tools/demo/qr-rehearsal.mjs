import { readFile } from 'node:fs/promises';

export async function installLocalQr(pool) {
  const { rows } = await pool.query("SELECT current_database() db, host(inet_server_addr()) address");
  if (rows[0].db !== 'sgci_qr_local_test' || rows[0].address !== '127.0.0.1') {
    throw Error('El proveedor sustituido requiere una base QR local independiente');
  }
  const script = name => readFile(new URL('../../backend/' + name, import.meta.url), 'utf8');
  const campaignSql = await script('qr-campaign.sql');
  const sql = (await script('qr-sandbox-permissions.sql')).replace(/^\\set.*$/m,'')
    .replace('\\ir qr-campaign.sql',()=>campaignSql);
  await pool.query(sql);
  await pool.query(`CREATE SCHEMA rehearsal;
    CREATE TABLE rehearsal.orders(id text PRIMARY KEY,body text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),canceled boolean NOT NULL DEFAULT false);
    GRANT USAGE ON SCHEMA rehearsal TO sgci_qr_runtime;
    GRANT SELECT, INSERT(id,body), UPDATE(canceled) ON rehearsal.orders TO sgci_qr_runtime`);
}
