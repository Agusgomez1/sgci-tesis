import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { Pool, PoolClient } from 'pg';
import type { Principal } from '../src/auth/identity.ts';
import { HttpError } from '../src/http/errors.ts';
import type { SaleState } from '../src/sales/query.ts';
import { fixSaleForCollection, saleDomain, saleFields, saleItems, SaleService } from '../src/sales/service.ts';
import { SaleResolutionService } from '../src/sales/resolution.ts';

const id = 'abcdef00-0000-0000-0000-000000000001';

test('UT-EST-01: devuelve el mismo objeto cuando contiene las dos claves esperadas', () => {
  const body = { paymentId: id, received: true };
  assert.strictEqual(saleFields(body, ['paymentId', 'received']), body);
});

for (const [name, body] of [
  ['UT-EST-02: rechaza null', null],
  ['UT-EST-03: rechaza un arreglo', []],
  ['UT-EST-04: rechaza una entrada textual', 'texto'],
  ['UT-EST-05: rechaza la ausencia de received', { paymentId: id }],
  ['UT-EST-06: rechaza una clave adicional', { paymentId: id, received: true, extra: 1 }],
] as const) {
  test(name, () => {
    assert.throws(() => saleFields(body, ['paymentId', 'received']), { code: 'INVALID_INPUT' });
  });
}

test('UT-ITE-15: ordena dos productos distintos conservando la cantidad de cada uno', () => {
  const secondId = 'abcdef00-0000-0000-0000-000000000002';
  const result = saleItems([{ productId: secondId, quantity: 7 }, { productId: id, quantity: 2 }]);
  assert.deepEqual(result, [{ productId: id, quantity: 2 }, { productId: secondId, quantity: 7 }]);
});

test('UT-ITE-01: normaliza el UUID y acumula cantidades del mismo producto', () => {
  assert.deepEqual(saleItems([{ productId: id, quantity: 2 }, { productId: id.toUpperCase(), quantity: 3 }]), [{ productId: id, quantity: 5 }]);
});

for (const [name, value] of [
  ['UT-ITE-02: rechaza null', null],
  ['UT-ITE-03: rechaza una lista vacía', []],
  ['UT-ITE-04: rechaza un objeto en lugar de una lista', {}],
  ['UT-ITE-05: rechaza un precio adicional', [{ productId: id, quantity: 1, price: '1.00' }]],
  ['UT-ITE-06: rechaza un UUID inválido', [{ productId: 'otro', quantity: 1 }]],
  ['UT-ITE-07: rechaza cantidad cero', [{ productId: id, quantity: 0 }]],
  ['UT-ITE-08: rechaza una cantidad negativa', [{ productId: id, quantity: -1 }]],
  ['UT-ITE-09: rechaza una cantidad fraccionaria', [{ productId: id, quantity: 0.5 }]],
  ['UT-ITE-10: rechaza una cantidad textual', [{ productId: id, quantity: '1' }]],
  ['UT-ITE-11: rechaza NaN', [{ productId: id, quantity: NaN }]],
  ['UT-ITE-12: rechaza Infinity', [{ productId: id, quantity: Infinity }]],
  ['UT-ITE-13: rechaza una cantidad superior al máximo', [{ productId: id, quantity: 2147483648 }]],
  ['UT-ITE-14: rechaza una suma de cantidades superior al máximo', [
    { productId: id, quantity: 2147483647 },
    { productId: id, quantity: 1 },
  ]],
] as const) {
  test(name, () => {
    assert.throws(() => saleItems(value), { code: 'INVALID_INPUT' });
  });
}

test('resolución exige canal, rol, declaraciones literales y referencias sin campos comerciales del cliente', async () => {
  const pool = { query() { throw new Error('No debe acceder a SQL'); } } as unknown as Pool;
  const service = new SaleResolutionService(pool);
  const principal: Principal = { userId: id, username: 'admin', displayName: 'Admin', role: 'ADMINISTRADOR', channel: 'WEB', expiresAt: new Date() };
  const cancel = { revisionId: id, paymentId: null, confirmed: true, noCashReceived: true };
  for (const body of [{ ...cancel, confirmed: false }, { ...cancel, noCashReceived: 'true' }, { ...cancel, amount: '0.01' }, { ...cancel, paymentId: 'otro' }]) {
    await assert.rejects(service.cancel(principal, id, body), { code: 'INVALID_INPUT' });
  }
  await assert.rejects(service.cancel({ ...principal, channel: 'MOBILE' }, id, cancel), { code: 'FORBIDDEN' });
  await assert.rejects(service.confirm({ ...principal, role: 'CAJERO' }, id, { paymentId: id, confirmed: true }), { code: 'FORBIDDEN' });
  await assert.rejects(service.confirm(principal, id, { paymentId: id, confirmed: false }), { code: 'INVALID_INPUT' });
});
const rejectedFixations = [
  ['UT-FIJ-01: rechaza accepted ausente sin SQL', 'WEB', { revisionId: id }, 'INVALID_INPUT'],
  ['UT-FIJ-02: rechaza accepted=false sin SQL', 'WEB', { revisionId: id, accepted: false }, 'INVALID_INPUT'],
  ['UT-FIJ-03: rechaza revisión inválida sin SQL', 'WEB', { revisionId: 'otro', accepted: true }, 'INVALID_INPUT'],
  ['UT-FIJ-04: rechaza total adicional sin SQL', 'WEB', { revisionId: id, accepted: true, total: '0.01' }, 'INVALID_INPUT'],
  ['UT-FIJ-05: deniega Mobile aun con aceptación válida, sin SQL', 'MOBILE', { revisionId: id, accepted: true }, 'FORBIDDEN'],
] as const;

for (const [name, channel, body, code] of rejectedFixations) {
  test(name, async () => {
    let queries = 0;
    const client = {
      query() {
        queries++;
        throw new Error('No debe acceder a SQL');
      },
    } as unknown as PoolClient;
    const principal: Principal = { userId: id, username: 'admin', displayName: 'Admin', role: 'ADMINISTRADOR', channel, expiresAt: new Date() };
    await assert.rejects(fixSaleForCollection(client, principal, id, body), { code });
    assert.equal(queries, 0);
  });
}

const uuid = (n: number) => `abcdef00-0000-0000-0000-${n.toString(16).padStart(12, '0')}`;
const actor: Principal = {
  userId: uuid(10), username: 'cajero', displayName: 'Cajero de prueba', role: 'CAJERO',
  channel: 'WEB', expiresAt: new Date('2099-01-01T00:00:00Z'),
};
const saleId = uuid(11);
const previousRevision = uuid(12);
const revisionId = uuid(13);
const period = { from: '2026-11-16', through: '2026-11-17' };
const bounds = {
  start: new Date('2026-11-16T03:00:00Z'),
  endExclusive: new Date('2026-11-18T03:00:00Z'),
};
const createdAt = new Date('2026-11-17T12:00:00Z');

function line(productId: string, quantity = 1) {
  return { productId, code: `P-${productId.slice(-4)}`, name: 'Producto de prueba', description: '',
    quantity, unitPrice: '2.50', subtotal: quantity === 1 ? '2.50' : '7.50' };
}

function saleRow(sale = saleId, lines = [line(id)], total = '2.50') {
  return {
    id: sale, responsible_id: actor.userId, username: actor.username, display_name: actor.displayName,
    state: 'PENDIENTE' as const, currency: 'ARS', created_at: createdAt, fixed_at: null,
    current_revision_id: revisionId, reviewed_at: createdAt, total, item_count: lines.length, lines,
    confirmed_at: null, consolidation_blocker: null, blocked_at: null, fiscal_obligation: null,
    payment_id: null, payment_state: null, payment_amount: null, payment_created_at: null,
    payment_method: 'EFECTIVO', payment_provider: null, payment_channel: null, payment_instrument: null,
    external_order: null, external_status: 'PREPARED', external_checked_at: null, external_occupied: false, external_incident: null,
    received_at: null, payment_username: null, payment_display_name: null,
    owner_active: true, owner_role: actor.role,
    resolution_kind: null, resolved_by: null, resolved_username: null, resolved_display_name: null,
    resolved_at: null, resolved_blocker: null, resolved_blocked_at: null, cash_not_received: null,
    resolution_refund_id: null, refund_id: null, refund_payment_id: null, refund_method: null,
    refund_amount: null, refunded_on: null, refund_reason: null, refund_responsible_id: null,
    refund_username: null, refund_display_name: null, refund_registered_at: null, refund_returned: null,
    receipt_reference: null, missing_receipt_reason: null,
  };
}

type Blocker = 'INSUFFICIENT_STOCK' | 'PRODUCT_INACTIVE' | 'CONSOLIDATION_FAILED';
type PresentationColumns = {
  state: SaleState;
  fixed_at: Date | null;
  confirmed_at: Date | null;
  consolidation_blocker: Blocker | null;
  blocked_at: Date | null;
  fiscal_obligation: 'PENDIENTE' | null;
  payment_state: 'PENDIENTE' | 'APROBADO' | 'RECHAZADO' | 'CANCELADO' | null;
  payment_created_at: Date | null;
  received_at: Date | null;
  resolution_kind: 'CANCELACION' | 'CONFIRMACION' | null;
  resolved_at: Date | null;
  resolved_blocker: Blocker | null;
  resolved_blocked_at: Date | null;
  cash_not_received: boolean | null;
  refund_method: 'EFECTIVO' | 'MERCADO_PAGO' | 'POS' | null;
  refund_registered_at: Date | null;
  refund_returned: boolean | null;
} & Record<
  'payment_id' | 'payment_amount' | 'payment_username' | 'payment_display_name' |
  'resolved_by' | 'resolved_username' | 'resolved_display_name' | 'resolution_refund_id' |
  'refund_id' | 'refund_payment_id' | 'refund_amount' | 'refunded_on' | 'refund_reason' |
  'refund_responsible_id' | 'refund_username' | 'refund_display_name' |
  'receipt_reference' | 'missing_receipt_reason', string | null
>;
type SaleRow = Omit<ReturnType<typeof saleRow>, keyof PresentationColumns> & PresentationColumns;

type Call =
  | { kind: 'pool' | 'client'; sql: string | RegExp; args: readonly unknown[] | undefined }
  | { kind: 'connect' | 'on' | 'remove' | 'release' };
type Outcome = { command: string; rows: readonly object[] };
type Step = { call: Call; result?: Outcome; error?: Error };

function saleWithSteps(t: TestContext, steps: Step[]) {
  let calls = 0;
  let matched = 0;
  const events = new EventEmitter();

  function next(actual: Call) {
    const step = steps[calls++];
    assert.ok(step, `operación inesperada: ${actual.kind}`);
    if ((actual.kind === 'pool' || actual.kind === 'client') &&
        (step.call.kind === 'pool' || step.call.kind === 'client')) {
      assert.equal(actual.kind, step.call.kind);
      assert.equal(typeof actual.sql, 'string');
      if (typeof actual.sql !== 'string') throw new Error('Se esperaba SQL textual');
      if (step.call.sql instanceof RegExp) assert.match(actual.sql, step.call.sql);
      else assert.equal(actual.sql, step.call.sql);
      assert.deepEqual(actual.args, step.call.args);
    } else {
      assert.deepEqual(actual, step.call);
    }
    matched++;
    if (step.error) throw step.error;
    return step.result;
  }

  function query(kind: 'pool' | 'client', sql: string, args?: unknown[]) {
    const result = next({ kind, sql, args });
    assert.ok(result, 'la consulta necesita un resultado explícito');
    return result;
  }

  const client = {
    async query(sql: string, args?: unknown[]) { return query('client', sql, args); },
    on(event: string, listener: () => void) {
      next({ kind: 'on' });
      assert.equal(event, 'error');
      assert.equal(events.listenerCount('error'), 0);
      events.on(event, listener);
      return this;
    },
    removeListener(event: string, listener: () => void) {
      next({ kind: 'remove' });
      assert.equal(event, 'error');
      assert.deepEqual(events.listeners(event), [listener]);
      events.removeListener(event, listener);
      return this;
    },
    release(discard: boolean) {
      next({ kind: 'release' });
      assert.equal(discard, false);
      assert.equal(events.listenerCount('error'), 0);
    },
  };
  // The pg interface also exposes callbacks and operations outside this contract.
  const pool = {
    async connect() { next({ kind: 'connect' }); return client; },
    async query(sql: string, args?: unknown[]) { return query('pool', sql, args); },
  } as unknown as Pool;
  t.after(() => {
    assert.equal(calls, steps.length, 'número de operaciones');
    assert.equal(matched, steps.length, 'operaciones en la secuencia esperada');
    assert.equal(events.listenerCount('error'), 0, 'listener retirado');
  });
  return new SaleService(pool);
}

const connect: Step = { call: { kind: 'connect' } };
const begin: Step[] = [connect, { call: { kind: 'on' } },
  { call: { kind: 'client', sql: 'BEGIN', args: undefined }, result: { command: 'BEGIN', rows: [] } }];
const commit: Step = { call: { kind: 'client', sql: 'COMMIT', args: undefined }, result: { command: 'COMMIT', rows: [] } };
const rollback: Step = { call: { kind: 'client', sql: 'ROLLBACK', args: undefined }, result: { command: 'ROLLBACK', rows: [] } };
const release: Step[] = [{ call: { kind: 'remove' } }, { call: { kind: 'release' } }];
const items = [{ productId: id, quantity: 1 }];
const createBody = { id: saleId, items };

function prepare(expectedRevision: string | null, normalizedItems: typeof items | null): Step {
  return { call: { kind: 'client', sql: 'SELECT sgci.prepare_sale($1,$2,$3,$4)',
    args: [actor.userId, saleId, expectedRevision, normalizedItems === null ? null : JSON.stringify(normalizedItems)] },
  result: { command: 'SELECT', rows: [{ prepare_sale: null }] } };
}

function detail(kind: 'pool' | 'client', owner: string | null, rows: SaleRow[]): Step {
  return { call: { kind, sql: /FROM sgci\.sale_lines[\s\S]*WHERE s\.id=\$1 AND \(\$2::uuid IS NULL OR s\.responsible_id=\$2\)/,
    args: [saleId, owner, null] }, result: { command: 'SELECT', rows } };
}

const dateBounds: Step = {
  call: { kind: 'pool', sql: /SELECT \$1::date::timestamp AT TIME ZONE \$3 AS start[\s\S]*AS "endExclusive"/,
    args: [period.from, period.through, 'America/Argentina/Buenos_Aires'] },
  result: { command: 'SELECT', rows: [bounds] },
};

function listing(rows: SaleRow[], state: 'PENDIENTE' | null = null): Step {
  return { call: { kind: 'pool', sql: /WITH filtered AS MATERIALIZED[\s\S]*LEFT JOIN details ON true/,
    args: [bounds.start, bounds.endExclusive, state, null, null, 101] }, result: { command: 'SELECT',
    rows: rows.length ? rows.map(row => ({ ...row, filtered_total: String(rows.length), position: '0',
      preview: row.lines.slice(0,3).map(({productId,name,quantity}) => ({productId,name,quantity})) })) : [{ id: null, filtered_total: '0', position: '0' }] } };
}

function assertDetail(result: Awaited<ReturnType<SaleService['get']>>, row: ReturnType<typeof saleRow>) {
  assert.equal(result.id, row.id);
  assert.deepEqual(result.responsible, { id: actor.userId, username: actor.username, displayName: actor.displayName });
  assert.equal(result.revisionId, row.current_revision_id);
  assert.equal(result.total, row.total);
  assert.deepEqual(result.items, row.lines);
  assert.equal(result.itemCount, row.item_count);
  assert.equal(result.next, null);
  assert.equal(result.payment, null);
  assert.equal(result.refund, null);
  assert.equal(result.resolution, null);
}

test('UT-FIJ-06: fija la revisión aceptada y lee el detalle propio con el mismo cliente', async () => {
  const row = saleRow(saleId, [line(id, 3)], '7.50');
  const fixed = new Date('2026-11-17T12:02:00Z');
  let queries = 0;
  const client = {
    async query(sql: string, args: unknown[]) {
      switch (++queries) {
        case 1:
          assert.equal(sql, 'SELECT sgci.fix_sale_for_collection($1,$2,$3)');
          assert.deepEqual(args, [actor.userId, saleId, revisionId]);
          return { command: 'SELECT', rows: [{ fix_sale_for_collection: null }] };
        case 2:
          assert.match(sql, /FROM sgci\.sale_lines[\s\S]*WHERE s\.id=\$1 AND \(\$2::uuid IS NULL OR s\.responsible_id=\$2\)/);
          assert.deepEqual(args, [saleId, actor.userId, null]);
          return { command: 'SELECT', rows: [{ ...row, fixed_at: fixed }] };
        default:
          throw new Error('Consulta inesperada en la fijación');
      }
    },
  } as unknown as PoolClient;

  const result = await fixSaleForCollection(client, actor, saleId, { revisionId, accepted: true });
  assert.equal(queries, 2);
  assertDetail(result, row);
  assert.equal(result.fixedAt, fixed);
});

test('UT-SER-10: prepara la venta con el responsable y las cantidades normalizadas', async t => {
  const row = saleRow(saleId, [line(id, 3)], '7.50');
  const sales = saleWithSteps(t, [...begin, prepare(null, [{ productId: id, quantity: 3 }]),
    detail('client', actor.userId, [row]), commit, ...release]);
  const result = await sales.create(actor, { id: saleId, items: [...items, { productId: id.toUpperCase(), quantity: 2 }] });
  assertDetail(result, row);
});

test('UT-SER-11: edita con la revisión esperada y devuelve el detalle nuevo', async t => {
  const row = saleRow();
  const sales = saleWithSteps(t, [...begin, prepare(previousRevision, items),
    detail('client', actor.userId, [row]), commit, ...release]);
  assertDetail(await sales.edit(actor, saleId, { expectedRevisionId: previousRevision, items }), row);
});

test('UT-SER-12: revisa con items nulos y devuelve la revisión leída', async t => {
  const row = saleRow();
  const sales = saleWithSteps(t, [...begin, prepare(previousRevision, null),
    detail('client', actor.userId, [row]), commit, ...release]);
  assertDetail(await sales.review(actor, saleId, { expectedRevisionId: previousRevision }), row);
});

test('UT-SER-13: deniega la creación Mobile antes de acceder a persistencia', async t => {
  const sales = saleWithSteps(t, []);
  await assert.rejects(sales.create({ ...actor, channel: 'MOBILE' }, createBody), { code: 'FORBIDDEN' });
});

test('UT-SER-14: traduce el fallo de preparación y solicita rollback y release', async t => {
  const error = Object.assign(new Error('preparación rechazada'), { code: 'P2002' });
  const sales = saleWithSteps(t, [...begin, { ...prepare(null, items), error }, rollback, ...release]);
  await assert.rejects(sales.create(actor, createBody), { code: 'SALE_CHANGED' });
});

test('UT-SER-15: propaga el fallo de conexión sin usar un cliente', async t => {
  const error = new Error('conexión rechazada');
  const sales = saleWithSteps(t, [{ ...connect, error }]);
  await assert.rejects(sales.create(actor, createBody), actual => actual === error);
});

test('UT-SER-16: propaga el fallo de COMMIT y limpia sin devolver el detalle', async t => {
  const error = new Error('COMMIT rechazado');
  const sales = saleWithSteps(t, [...begin, prepare(null, items), detail('client', actor.userId, [saleRow()]),
    { ...commit, error }, rollback, ...release]);
  await assert.rejects(sales.create(actor, createBody), actual => actual === error);
});

test('UT-SER-17: devuelve NOT_FOUND cuando no hay fila de detalle', async t => {
  const sales = saleWithSteps(t, [detail('pool', null, [])]);
  await assert.rejects(sales.get(actor, saleId), { code: 'NOT_FOUND' });
});

test('UT-SER-18: devuelve SALE_CHANGED ante una revisión antigua', async t => {
  const sales = saleWithSteps(t, [detail('pool', null, [saleRow()])]);
  await assert.rejects(sales.get(actor, saleId, { revisionId: previousRevision }), { code: 'SALE_CHANGED' });
});

test('UT-SER-19: rechaza after sin revisión antes de consultar', async t => {
  const sales = saleWithSteps(t, []);
  await assert.rejects(sales.get(actor, saleId, { after: id }), { code: 'INVALID_INPUT' });
});

test('UT-SER-20: propaga el fallo al leer ventas después de obtener los límites', async t => {
  const error = new Error('lectura de ventas rechazada');
  const sales = saleWithSteps(t, [dateBounds, { ...listing([]), error }]);
  await assert.rejects(sales.list(actor, period), actual => actual === error);
});

test('UT-SER-21: devuelve lista vacía y cursor nulo con límites válidos', async t => {
  const sales = saleWithSteps(t, [dateBounds, listing([])]);
  assert.deepEqual(await sales.list(actor, period), { sales: [], next: null, total: '0', offset: '0', limit: 100 });
});

test('UT-SER-22: entrega cien ventas y forma el cursor con la última entregada', async t => {
  const rows = Array.from({ length: 101 }, (_, n) => ({
    ...saleRow(uuid(200 - n)),
    current_revision_id: uuid(500 + n),
  }));
  const sales = saleWithSteps(t, [dateBounds, listing(rows, 'PENDIENTE')]);
  const page = await sales.list(actor, { ...period, state: 'PENDIENTE' });
  assert.deepEqual(page.sales.map(sale => [sale.id, sale.revisionId, sale.state, sale.total]),
    rows.slice(0, 100).map(row => [row.id, row.current_revision_id, row.state, row.total]));
  assert.ok(page.next);
  assert.deepEqual(JSON.parse(Buffer.from(page.next, 'base64url').toString('utf8')),
    [1, period.from, period.through, 'PENDIENTE', 100, createdAt.toISOString(), uuid(101)]);
});

test('UT-SER-23: conserva el total de renglones y continúa desde el último entregado', async t => {
  const lines = Array.from({ length: 101 }, (_, n) => line(uuid(300 + n)));
  const sales = saleWithSteps(t, [detail('pool', null, [saleRow(saleId, lines, '252.50')])]);
  const result = await sales.get(actor, saleId);
  assert.deepEqual(result.items, lines.slice(0, 100));
  assert.equal(result.itemCount, 101);
  assert.equal(result.total, '252.50');
  assert.equal(result.next, uuid(399));
});

test('UT-SER-24: getOwn restringe la consulta al responsable del principal', async t => {
  const row = saleRow();
  const sales = saleWithSteps(t, [detail('pool', actor.userId, [row])]);
  assertDetail(await sales.getOwn(actor, saleId), row);
});

const admin: Principal = {
  ...actor, userId: uuid(40), username: 'admin_consulta', displayName: 'Administrador de consulta', role: 'ADMINISTRADOR',
};
const otherCashier: Principal = {
  ...actor, userId: uuid(41), username: 'otro_cajero', displayName: 'Otro cajero de consulta',
};
const refundAdmin = { id: uuid(42), username: 'admin_devolucion', displayName: 'Administrador de devolución' };
const resolutionAdmin = { id: uuid(43), username: 'admin_resolucion', displayName: 'Administrador de resolución' };
const historicalCashier = { id: actor.userId, username: 'cajero_historico', displayName: 'Cajero al cobrar' };

const reviewedAt = new Date('2026-11-17T12:01:00Z');
const fixedAt = new Date('2026-11-17T12:02:00Z');
const paymentCreatedAt = new Date('2026-11-17T12:03:00Z');
const receivedAt = new Date('2026-11-17T12:04:00Z');
const blockedAt = new Date('2026-11-17T12:05:00Z');
const confirmedAt = new Date('2026-11-17T12:06:00Z');
const refundedOn = '2026-11-17';
const refundRegisteredAt = new Date('2026-11-17T13:00:00Z');
const paymentId = uuid(44);
const refundId = uuid(45);

const withoutPayment = {
  ...saleRow(saleId, [{ ...line(id), unitPrice: '2.5', subtotal: '2.5' }], '2.5'),
  reviewed_at: reviewedAt,
} satisfies SaleRow;
const approvedPayment = {
  ...withoutPayment,
  fixed_at: fixedAt,
  payment_id: paymentId,
  payment_state: 'APROBADO',
  payment_amount: '2.5',
  payment_created_at: paymentCreatedAt,
  received_at: receivedAt,
  payment_username: historicalCashier.username,
  payment_display_name: historicalCashier.displayName,
} satisfies SaleRow;
const blockedSale = {
  ...approvedPayment, consolidation_blocker: 'INSUFFICIENT_STOCK', blocked_at: blockedAt,
} satisfies SaleRow;
const refundedSale = {
  ...blockedSale,
  refund_id: refundId,
  refund_payment_id: paymentId,
  refund_method: 'EFECTIVO',
  refund_amount: '2.5',
  refunded_on: refundedOn,
  refund_reason: 'Devolución total por falta de stock',
  refund_responsible_id: refundAdmin.id,
  refund_username: refundAdmin.username,
  refund_display_name: refundAdmin.displayName,
  refund_registered_at: refundRegisteredAt,
  refund_returned: true,
  receipt_reference: 'REC-EFE-001',
} satisfies SaleRow;
const confirmedSale = {
  ...approvedPayment, state: 'CONFIRMADA', confirmed_at: confirmedAt, fiscal_obligation: 'PENDIENTE',
} satisfies SaleRow;
const resolvedSale = {
  ...confirmedSale,
  resolution_kind: 'CONFIRMACION',
  resolved_by: resolutionAdmin.id,
  resolved_username: resolutionAdmin.username,
  resolved_display_name: resolutionAdmin.displayName,
  resolved_at: confirmedAt,
  resolved_blocker: 'INSUFFICIENT_STOCK',
  resolved_blocked_at: blockedAt,
  cash_not_received: false,
} satisfies SaleRow;

type Summary = Omit<Awaited<ReturnType<SaleService['list']>>['sales'][number], 'productSummary'>;
type PresentationCase = {
  id: string;
  name: string;
  row: SaleRow;
  principal: Principal;
  check: (sale: Summary) => void;
};

const noWriteActions = { cancel: false, confirm: false, recordRefund: false, cancelRefunded: false };
const presentationCases: PresentationCase[] = [
  {
    id: 'UT-PRE-01', name: 'representa opcionales nulos y normaliza importes',
    row: withoutPayment, principal: admin,
    check(sale) {
      assert.deepEqual([sale.payment, sale.refund, sale.resolution], [null, null, null]);
      assert.equal(sale.total, '2.50');
    },
  },
  {
    id: 'UT-PRE-02', name: 'conserva el pago de efectivo y su responsable histórico',
    row: approvedPayment, principal: admin,
    check(sale) {
      assert.deepEqual(sale.payment, {
        id: paymentId, method: 'EFECTIVO', amount: '2.50', currency: 'ARS', state: 'APROBADO',
        createdAt: paymentCreatedAt, receivedAt, responsible: historicalCashier,
        provider: null, channel: null, instrument: null, external: null,
      });
      assert.equal(sale.total, '2.50');
    },
  },
  {
    id: 'UT-PRE-03', name: 'informa impedimento de stock y su fecha',
    row: blockedSale, principal: admin,
    check(sale) {
      assert.deepEqual(sale.consolidation, {
        requiresAdministrator: true, reason: 'INSUFFICIENT_STOCK', blockedAt,
      });
    },
  },
  {
    id: 'UT-PRE-04', name: 'informa ausencia de impedimento',
    row: withoutPayment, principal: admin,
    check(sale) {
      assert.deepEqual(sale.consolidation, { requiresAdministrator: false, reason: null, blockedAt: null });
    },
  },
  {
    id: 'UT-PRE-05', name: 'representa la devolución total registrada y su responsable histórico',
    row: refundedSale, principal: admin,
    check(sale) {
      assert.deepEqual(sale.refund, {
        id: refundId, paymentId, method: 'EFECTIVO', amount: '2.50', currency: 'ARS',
        refundedOn, reason: 'Devolución total por falta de stock', registeredAt: refundRegisteredAt,
        returned: true, responsible: refundAdmin, receiptReference: 'REC-EFE-001', missingReceiptReason: null,
      });
      assert.equal(sale.payment?.state, 'APROBADO');
      assert.equal(sale.state, 'PENDIENTE');
    },
  },
  {
    id: 'UT-PRE-06', name: 'representa la resolución y conserva el impedimento previo',
    row: resolvedSale, principal: admin,
    check(sale) {
      assert.deepEqual(sale.resolution, {
        kind: 'CONFIRMACION', at: confirmedAt, responsible: resolutionAdmin,
        previousBlocker: 'INSUFFICIENT_STOCK', previousBlockedAt: blockedAt,
        noCashReceived: false, refundId: null,
      });
    },
  },
  {
    id: 'UT-PRE-07', name: 'deniega las capacidades sobre una venta ajena al Cajero Web',
    row: withoutPayment, principal: otherCashier,
    check(sale) { assert.deepEqual(sale.actions, noWriteActions); },
  },
  {
    id: 'UT-PRE-08', name: 'informa confirmación disponible para Administrador Web',
    row: blockedSale, principal: admin,
    check(sale) {
      assert.deepEqual(sale.actions, { ...noWriteActions, confirm: true, recordRefund: true });
    },
  },
  {
    id: 'UT-PRE-09', name: 'informa capacidades de escritura falsas para Cajero MOBILE',
    row: withoutPayment, principal: { ...actor, channel: 'MOBILE' },
    check(sale) { assert.deepEqual(sale.actions, noWriteActions); },
  },
  {
    id: 'UT-PRE-09', name: 'informa capacidades de escritura falsas para Administrador MOBILE',
    row: blockedSale, principal: { ...admin, channel: 'MOBILE' },
    check(sale) { assert.deepEqual(sale.actions, noWriteActions); },
  },
  {
    id: 'UT-PRE-10', name: 'informa cancelación disponible para Administrador Web sobre Cajero inactivo',
    row: { ...withoutPayment, owner_active: false }, principal: admin,
    check(sale) { assert.deepEqual(sale.actions, { ...noWriteActions, cancel: true }); },
  },
  {
    id: 'UT-PRE-11', name: 'informa solo cierre como venta devuelta para Administrador Web',
    row: refundedSale, principal: admin,
    check(sale) { assert.deepEqual(sale.actions, { ...noWriteActions, cancelRefunded: true }); },
  },
  {
    id: 'UT-PRE-12', name: 'conserva confirmación, obligación fiscal pendiente y comprobante nulo',
    row: confirmedSale, principal: admin,
    check(sale) {
      assert.equal(sale.state, 'CONFIRMADA');
      assert.equal(sale.confirmedAt, confirmedAt);
      assert.equal(sale.fiscalObligation, 'PENDIENTE');
      assert.equal(sale.invoice, null);
    },
  },
];

for (const { id: caseId, name, row, principal, check } of presentationCases) {
  test(`${caseId} [get]: ${name}`, async t => {
    const sale = await saleWithSteps(t, [detail('pool', null, [row])]).get(principal, row.id);
    assert.equal(sale.id, row.id);
    check(sale);
    if (caseId === 'UT-PRE-01') {
      assert.deepEqual(sale.items, [line(id)]);
    }
  });

  test(`${caseId} [list]: ${name}`, async t => {
    const page = await saleWithSteps(t, [dateBounds, listing([row])]).list(principal, period);
    assert.equal(page.sales.length, 1);
    assert.equal(page.next, null);
    const [sale] = page.sales;
    assert.ok(sale);
    assert.equal(sale.id, row.id);
    check(sale);
  });
}

test('UT-DOM-01: devuelve el mismo valor resuelto por el callback', async () => {
  const value = { saleId };
  let calls = 0;
  const result = await saleDomain(async () => {
    calls++;
    return value;
  });
  assert.strictEqual(result, value);
  assert.equal(calls, 1);
});

const domainTranslations = [
  ['UT-DOM-02', 'P2001', 'INVALID_INPUT'],
  ['UT-DOM-03', 'P2002', 'SALE_CHANGED'],
  ['UT-DOM-04', 'P2003', 'FORBIDDEN'],
  ['UT-DOM-05', 'P2004', 'NOT_FOUND'],
  ['UT-DOM-06', 'P2005', 'SALE_FIXED'],
  ['UT-DOM-07', 'P2006', 'SALE_UNAVAILABLE'],
  ['UT-DOM-08', 'P2101', 'CASH_NOT_RECEIVED'],
  ['UT-DOM-09', 'P2102', 'PAYMENT_CONFLICT'],
  ['UT-DOM-10', 'P2201', 'REFUND_CONFLICT'],
  ['UT-DOM-11', 'P2202', 'SALE_REFUNDED'],
] as const;

for (const [caseId, code, expected] of domainTranslations) {
  test(`${caseId}: traduce ${code} a HttpError ${expected}`, async () => {
    let calls = 0;
    await assert.rejects(saleDomain(async () => {
      calls++;
      throw { code };
    }), error => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.code, expected);
      return true;
    });
    assert.equal(calls, 1);
  });
}

const unhandledRejections = [
  ['UT-DOM-12: propaga el mismo error con código desconocido', Object.assign(new Error('Error de prueba'), { code: 'P9999' })],
  ['UT-DOM-13: propaga el mismo error sin code', new Error('Error de prueba sin código')],
  ['UT-DOM-14: conserva null como motivo de rechazo', null],
] as const;

for (const [name, reason] of unhandledRejections) {
  test(name, async () => {
    let calls = 0;
    await assert.rejects(saleDomain(async () => {
      calls++;
      throw reason;
    }), actual => {
      assert.strictEqual(actual, reason);
      return true;
    });
    assert.equal(calls, 1);
  });
}
