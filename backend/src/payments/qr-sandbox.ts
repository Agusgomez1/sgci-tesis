import { request } from 'node:https';
import { readFile, realpath, lstat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, basename, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import type { ExternalResource } from '../sales/external.ts';
import type { OrdersRequest, OrdersResponse, OrdersTransport } from './orders-provider.ts';
import { HttpError } from '../http/errors.ts';

export interface QrAuthorization {
  campaignId: string;
  maxOrders: number;
  maxTotalAmount: string;
  accountId: string;
  applicationId: string;
  resourceId: string;
  allowCancellation?: boolean;
  allowReplay?: boolean;
  allowAdministrativeQuery?: boolean;
  authorizedFrom: string;
  authorizedUntil: string;
}
const denied = () => { throw new HttpError('FORBIDDEN'); };
export function checkQrAuthorization(g: QrAuthorization, now = Date.now()) {
  const fields = ['campaignId','maxOrders','maxTotalAmount','accountId','applicationId','resourceId',
    'allowCancellation','allowReplay','allowAdministrativeQuery','authorizedFrom','authorizedUntil'];
  if (!g || typeof g !== 'object' || Object.keys(g).some(key => !fields.includes(key))) denied();
  const from = Date.parse(g.authorizedFrom), until = Date.parse(g.authorizedUntil);
  for (const flag of [g.allowCancellation,g.allowReplay,g.allowAdministrativeQuery]) {
    if (flag !== undefined && typeof flag !== 'boolean') denied();
  }
  if (![g.authorizedFrom,g.authorizedUntil].every(t => typeof t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(t)) ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(g.campaignId) ||
      !Number.isSafeInteger(g.maxOrders) || g.maxOrders < 1 || g.maxOrders > 1000 ||
      typeof g.maxTotalAmount !== 'string' || !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(g.maxTotalAmount) || g.maxTotalAmount === '0.00' ||
      typeof g.accountId !== 'string' || !/^[1-9]\d{0,19}$/.test(g.accountId) ||
      typeof g.applicationId !== 'string' || !/^[1-9]\d{0,19}$/.test(g.applicationId) ||
      typeof g.resourceId !== 'string' || !/^[\w-]{1,64}$/.test(g.resourceId) ||
      !Number.isFinite(from) || !Number.isFinite(until) || from > now || now >= until || until - from > 3600000) denied();
}

export async function privateJson(path: string) {
  if (!path || !isAbsolute(path)) denied();
  const canonical = await realpath(path);
  if (process.platform === 'win32' ? canonical.toLowerCase() !== path.replaceAll('/', '\\').toLowerCase() : canonical !== path) denied();
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 8192) denied();
  if (process.platform === 'win32') {
    const script = fileURLToPath(new URL('../../../tools/mercadopago/permissions.ps1', import.meta.url));
    const env = { ...process.env };
    delete env.PSModulePath;
    const result = execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-File',script,
      '-Root',dirname(path),'-FileNamesJson',JSON.stringify([basename(path)])], { env, windowsHide: true, encoding: 'utf8', timeout: 5000 });
    if (JSON.parse(result).restricted !== true) denied();
  } else if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) denied();
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
}

// Fixed TLS origins. No proxy, redirects, SDK retries or provider error bodies in logs.
function jsonRequest(hostname: string, q: OrdersRequest, token: string): Promise<OrdersResponse> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname, port: 443, servername: hostname, path: q.path, method: q.method,
      signal: q.signal, agent: false, rejectUnauthorized: true, minVersion: 'TLSv1.2',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json',
        ...(q.body ? { 'Content-Type': 'application/json' } : {}), ...(q.key ? { 'X-Idempotency-Key': q.key } : {}) } }, res => {
      const status = res.statusCode ?? 0;
      const retryAfter = res.headers['retry-after'];
      if (status < 200 || status >= 300) {
        res.destroy();
        resolve({ authenticated: true, status, ...(typeof retryAfter === 'string' ? { retryAfter } : {}) });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 65536) res.destroy(new Error('QR_RESPONSE_LIMIT'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        try { resolve({ authenticated: true, status, body: size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined }); }
        catch { reject(new Error('QR_RESPONSE_FORMAT')); }
      });
    });
    req.on('error', reject);
    req.end(q.body);
  });
}

interface DispatchIntent {
  reference: string; amount: string; kind: string; external_id: string | null; creation_body: string; create_key: string; cancel_key: string;
  query_budget: string | null;
}

/** Bind each send to one durable command, the original payment amount and its resource. */
export function assertBoundQrRequest(g: QrAuthorization, q: OrdersRequest, intent: DispatchIntent | undefined) {
  if (!intent) return denied();
  if (intent.kind === 'CREATE' || intent.kind === 'REPLAY') {
    if (intent.kind === 'REPLAY' && !g.allowReplay || q.method !== 'POST' || q.path !== '/v1/orders' ||
        q.key !== intent.create_key || q.body !== intent.creation_body || intent.external_id !== null) denied();
    const b = JSON.parse(intent.creation_body);
    if (b.type !== 'qr' || b.external_reference !== intent.reference || b.total_amount !== intent.amount ||
        b.config?.qr?.external_pos_id !== g.resourceId || b.config.qr.mode !== 'hybrid') denied();
    return;
  }
  if (!intent.external_id || !/^ORD[A-Za-z0-9_-]{1,125}$/.test(intent.external_id) || q.body !== undefined) return denied();
  const path = '/v1/orders/' + intent.external_id;
  if (intent.kind === 'CANCEL' && g.allowCancellation && q.method === 'POST' && q.path === path + '/cancel' && q.key === intent.cancel_key) return;
  if (intent.kind === 'QUERY' && q.method === 'GET' && q.path === path && q.key === undefined &&
      (intent.query_budget !== 'EXTRAORDINARY' || g.allowAdministrativeQuery)) return;
  denied();
}

export async function openQrSandbox(pool: Pool, grantPath: string, credentialPath: string) {
  if (process.env.NODE_ENV !== 'test' || process.env.HOST !== '127.0.0.1' || process.env.SGCI_TEST_ALLOW_RESET ||
      process.env.AUTH_TRUSTED_PROXY || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') denied();
  const db = (await pool.query('SELECT current_database() db,current_user AS role,host(inet_server_addr()) address')).rows[0];
  if (db.db !== 'sgci_qr_acceptance_test' || db.role !== 'sgci_qr_runtime' || db.address !== '127.0.0.1') denied();
  const grant: QrAuthorization = Object.freeze(await privateJson(grantPath));
  await verifyStoredQrGrant(pool,grant);
  if (basename(credentialPath) !== 'qr.json') denied();
  const config = await privateJson(credentialPath);
  if (config.version !== 1 || config.integration !== 'qr' || config.environment !== 'test' || config.country !== 'AR' ||
      config.credentialOrigin !== 'panel_pruebas' || config.applicationId !== grant.applicationId ||
      config.expectedUserId !== grant.accountId || typeof config.accessToken !== 'string' ||
      !/^[A-Za-z0-9._~+/=-]{20,4096}$/.test(config.accessToken)) denied();
  const identity = await jsonRequest('api.mercadolibre.com', { method: 'GET', path: '/users/me',
    signal: AbortSignal.timeout(5000) }, config.accessToken);
  const me = identity.body as { id?: unknown; country_id?: string; site_id?: string; tags?: unknown[] } | undefined;
  if (identity.status !== 200 || String(me?.id) !== grant.accountId || me?.country_id !== 'AR' ||
      me.site_id !== 'MLA' || !Array.isArray(me.tags) || !me.tags.includes('test_user')) denied();
  const resource: ExternalResource = { environment: 'test', channel: 'QR', accountId: grant.accountId,
    applicationId: grant.applicationId, resourceId: grant.resourceId };
  return { grant, resource, transport: qrOrdersTransport(pool, grant, q => jsonRequest('api.mercadopago.com', q, config.accessToken)) };
}

export async function verifyStoredQrGrant(pool: Pool, grant: QrAuthorization, now = Date.now()) {
  checkQrAuthorization(grant,now);
  const saved = await pool.query('SELECT 1 FROM sgci.qr_campaigns WHERE id=$1 AND manifest=$2::jsonb',
    [grant.campaignId,JSON.stringify(grant)]);
  if (!saved.rowCount) denied();
}

export function qrOrdersTransport(pool: Pool, grant: QrAuthorization, send: OrdersTransport['send']): OrdersTransport {
  return { async send(q) {
    checkQrAuthorization(grant);
    const bound = await pool.query<DispatchIntent>(`SELECT o.external_reference::text reference,m.amount::text amount,o.external_id,o.creation_body,o.idempotency_key::text create_key,
      a.cancel_key::text,c.kind,c.query_budget FROM sgci.external_orders o JOIN sgci.external_adapter_state a ON a.order_id=o.id
      JOIN sgci.external_command_attempts c ON c.order_id=o.id AND c.id=a.lease_token
      LEFT JOIN sgci.qr_campaign_orders m ON m.order_id=o.id
      WHERE (m.campaign_id=$1 OR c.kind='QUERY') AND o.account_id=$2 AND o.application_id=$3 AND o.resource_id=$4
        AND o.channel='QR' AND o.environment='test' AND a.lease_until>clock_timestamp() AND c.finished_at IS NULL
        AND (($5='GET' AND c.kind='QUERY' AND $6='/v1/orders/'||o.external_id) OR
             ($5='POST' AND ((c.kind IN ('CREATE','REPLAY') AND o.idempotency_key::text=$7) OR
                              (c.kind='CANCEL' AND a.cancel_key::text=$7))))`,
    [grant.campaignId,grant.accountId,grant.applicationId,grant.resourceId,q.method,q.path,q.key ?? null]);
    if (bound.rowCount !== 1) return denied();
    assertBoundQrRequest(grant,q,bound.rows[0]);
    checkQrAuthorization(grant);
    return send(q);
  } };
}
