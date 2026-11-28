import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSale, parseSalePage, parseSaleSummary, quantityInput } from '../src/api/sales.ts';
const id = '00000000-0000-0000-0000-000000000001';
const at = '2026-11-11T15:00:00.000Z';
const responsible = { id, username: 'operador', displayName: 'Operador' };
function prepared() {
  return { id, responsible, state: 'PENDIENTE', currency: 'ARS', total: '9007199254740993.17', createdAt: at, reviewedAt: at,
    revisionId: id, fixedAt: null, confirmedAt: null, fiscalObligation: null, invoice: null, payment: null,
    consolidation: { requiresAdministrator: false, reason: null, blockedAt: null }, actions: { cancel: false, confirm: false, recordRefund: false, cancelRefunded: false }, refund: null, resolution: null, itemCount: 1, next: null,
    items: [{ productId: id, code: 'P', name: 'Producto', description: '', quantity: 1, unitPrice: '9007199254740993.17', subtotal: '9007199254740993.17' }] };
}
const listing = (sales: Array<Pick<ReturnType<typeof prepared>, 'itemCount' | 'items'>>, next: string | null = null) => ({ sales: sales.map(s => ({ ...s, productSummary: { itemCount: s.itemCount, items: s.items.slice(0,3).map(({productId,name,quantity})=>({productId,name,quantity})) } })), next, total: String(sales.length), offset: '0', limit: 100 });

test('detalle y lista conservan centavos fuera del entero seguro y distinguen obligación de comprobante', () => {
  const s = prepared(); assert.equal(parseSale(s)?.total, s.total);
  const confirmed = { ...s, state: 'CONFIRMADA', fixedAt: at, confirmedAt: at, fiscalObligation: 'PENDIENTE',
    payment: { id, method: 'EFECTIVO', state: 'APROBADO', amount: s.total, currency: 'ARS', createdAt: at, receivedAt: at, responsible } };
  assert.ok(parseSale(confirmed)); assert.equal(parseSalePage(listing([confirmed]))?.sales[0]?.invoice, null);
  assert.equal(parseSaleSummary({ ...confirmed, fiscalObligation: null }), null);
});
test('rechaza una confirmación sin pago, una recepción ausente y un impedimento contradictorio', () => {
  const s = prepared(); assert.equal(parseSale({ ...s, state: 'CONFIRMADA' }), null);
  assert.equal(parseSale({ ...s, consolidation: { requiresAdministrator: true, reason: 'INSUFFICIENT_STOCK', blockedAt: at } }), null);
  assert.equal(parseSale({ ...s, fixedAt: at }), null);
  assert.equal(parseSale({ ...s, fixedAt: at, payment: { id, method: 'EFECTIVO', state: 'APROBADO', amount: s.total, currency: 'ARS', createdAt: at, receivedAt: null, responsible } }), null);
});
test('pago aprobado con impedimento permanece pendiente y mantiene su importe', () => {
  const s = prepared();
  const blocked = { ...s, fixedAt: at, payment: { id, method: 'EFECTIVO', state: 'APROBADO', amount: s.total, currency: 'ARS', createdAt: at, receivedAt: at, responsible },
    consolidation: { requiresAdministrator: true, reason: 'INSUFFICIENT_STOCK', blockedAt: at } };
  assert.ok(parseSale(blocked)); assert.equal(parseSale({ ...blocked, payment: { ...blocked.payment, amount: '1.00' } }), null);
});

test('evidencia de consolidación se valida, conserva compatibilidad y no acepta otra revisión o fecha', () => {
  const s = prepared();
  const validation = { phase: 'CONSOLIDATION', revisionId: id, observedAt: at,
    issues: [{ reason: 'INSUFFICIENT_STOCK', productId: id, requested: 1, available: 0 }] };
  const blocked = { ...s, fixedAt: at, payment: { id, method: 'EFECTIVO', state: 'APROBADO', amount: s.total, currency: 'ARS', createdAt: at, receivedAt: at, responsible },
    consolidation: { requiresAdministrator: true, reason: 'INSUFFICIENT_STOCK', blockedAt: at, validation } };
  assert.deepEqual(parseSale(blocked)?.consolidation.validation, validation);
  for (const invalid of [{ ...validation, phase: 'PREPARE' }, { ...validation, revisionId: id.replace(/1$/, '2') },
    { ...validation, observedAt: '2026-11-23T15:00:00.000Z' }, { ...validation, issues: [{ reason: 'interno' }] }]) {
    assert.equal(parseSale({ ...blocked, consolidation: { ...blocked.consolidation, validation: invalid } }), null);
  }
  const projected = parseSale({ ...blocked, consolidation: { ...blocked.consolidation, secret: 'privado', validation: { ...validation, sql: 'privado' } } });
  assert.deepEqual(projected?.consolidation, blocked.consolidation);
});
test('rechaza renglones duplicados, montos inconsistentes, números y respuestas malformadas', () => {
  const s = prepared();
  for (const bad of [null, {}, { ...s, items: null }, { ...s, items: [null] }, { ...s, responsible: null },
    { ...s, items: [...s.items, ...s.items], itemCount: 2 }, { ...s, total: 12.34 }, { ...s, total: '1.00' },
    { ...s, items: [{ ...s.items[0], quantity: 2 }] }, { ...s, invoice: {} }]) assert.equal(parseSale(bad), null);
});
test('admite detalle paginado sin imponer máximo comercial y rechaza cursor incongruente', () => {
  const s = prepared(); const page = { ...s, itemCount: 101, total: '9007199254740994.17', next: id };
  assert.ok(parseSale(page)); assert.equal(parseSale({ ...page, next: '00000000-0000-0000-0000-000000000002' }), null);
  assert.ok(parseSalePage(listing([]))); assert.equal(parseSalePage(listing([], 'abc')), null);
  assert.equal(parseSalePage(listing([s,s])), null);
  assert.equal(parseSalePage(listing([s], '<script>')), null);
});
test('cantidades enteras positivas sin decimales, desbordes ni notación exponencial', () => {
  for (const value of ['', '0', '-1', '1.5', '1e2', '2147483648']) assert.equal(quantityInput(value), null);
  assert.equal(quantityInput('2'), 2); assert.equal(quantityInput('2147483647'), 2147483647);
});
test('cancelación conserva declaración y resolutor y rechaza cobro aprobado o acciones sobre cierre', () => {
  const s = prepared(); const r = { kind: 'CANCELACION', responsible, at, refundId: null, noCashReceived: true, previousBlocker: null, previousBlockedAt: null };
  const closed = { ...s, state: 'CANCELADA', resolution: r };
  assert.ok(parseSale(closed)); assert.equal(parseSale({ ...closed, resolution: null }), null);
  assert.equal(parseSale({ ...closed, actions: { cancel: true, confirm: false } }), null);
  assert.equal(parseSale({ ...closed, resolution: { ...r, refundId: null, noCashReceived: false } }), null);
  const paid = { ...closed, fixedAt: at, payment: { id, method: 'EFECTIVO', state: 'CANCELADO', amount: s.total, currency: 'ARS', createdAt: at, receivedAt: null, responsible } };
  assert.ok(parseSale(paid)); assert.equal(parseSale({ ...paid, payment: { ...paid.payment, state: 'APROBADO', receivedAt: at } }), null);
});
test('resolución administrativa muestra impedimento histórico sin declarar ausencia de cobro', () => {
  const s = prepared(); const resolution = { kind: 'CONFIRMACION', responsible, at, refundId: null, noCashReceived: false, previousBlocker: 'INSUFFICIENT_STOCK', previousBlockedAt: at };
  const done = { ...s, state: 'CONFIRMADA', fixedAt: at, confirmedAt: at, fiscalObligation: 'PENDIENTE', resolution,
    payment: { id, method: 'EFECTIVO', state: 'APROBADO', amount: s.total, currency: 'ARS', createdAt: at, receivedAt: at, responsible } };
  assert.ok(parseSale(done)); assert.equal(parseSale({ ...done, resolution: { ...resolution, previousBlockedAt: null } }), null);
  assert.equal(parseSale({ ...s, actions: { cancel: false, confirm: true } }), null);
  assert.equal(parseSale({ ...done, resolution: { ...resolution, refundId: null, noCashReceived: true } }), null);
});

test('devolución exige pago coincidente, fecha real y declaración; cierre conserva aprobación con evidencia identificada', () => {
  const s = prepared(); const payment = { id, method: 'EFECTIVO', state: 'APROBADO', amount: s.total, currency: 'ARS', createdAt: at, receivedAt: at, responsible };
  const refund = { id, paymentId: id, method: 'EFECTIVO', amount: s.total, currency: 'ARS', refundedOn: '2024-02-29', reason: 'Total devuelto',
    registeredAt: at, returned: true, responsible, receiptReference: null, missingReceiptReason: null };
  const returned = { ...s, fixedAt: at, payment, refund, actions: { ...s.actions, cancelRefunded: true } };
  assert.ok(parseSale(returned));
  const closed = { ...returned, state: 'CANCELADA', actions: s.actions, resolution: { kind: 'CANCELACION', at, responsible,
    previousBlocker: 'INSUFFICIENT_STOCK', previousBlockedAt: at, noCashReceived: false, refundId: id } };
  assert.ok(parseSale(closed)); assert.equal(parseSalePage(listing([closed]))?.sales[0]?.payment?.state, 'APROBADO');
  for (const value of [{ ...returned, actions: { ...returned.actions, confirm: true } }, { ...returned, actions: { ...returned.actions, recordRefund: true } },
    ...[{ amount: '1.00' }, { paymentId: 'otro' }, { returned: false }, { refundedOn: '2025-02-29' }, { responsible: null }].map(change => ({ ...returned, refund: { ...refund, ...change } })),
    { ...closed, refund: null }, { ...closed, resolution: { ...closed.resolution, refundId: null } },
    { ...closed, resolution: { ...closed.resolution, noCashReceived: true } }, { ...closed, actions: returned.actions }]) assert.equal(parseSale(value), null);
});


test('T68 contrato enriquecido conserva hechos del listado Web', () => {
  const sale = { ...prepared(), productSummary: { itemCount: 1, items: [{ productId: id, name: 'Histórico', quantity: 1 }] } };
  const page = parseSalePage({ sales: [sale], next: null, total: '1', offset: '0', limit: 100 });
  assert.ok(page); assert.equal(page.sales[0]?.id, id); assert.equal(page.sales[0]?.total, sale.total);
});


test('T69 rechaza conteos, posición, tamaños y resumen históricos incoherentes', () => {
  const page = listing([prepared()]); assert.ok(parseSalePage(page));
  for (const bad of [{total: 1},{total:'01'},{total:'0'},{offset:'2'},{offset:'-1'},{limit:11},{next:'abc'},
    {sales:[{...page.sales[0],productSummary:{itemCount:4,items:page.sales[0]!.productSummary.items}}]},
    {sales:[{...page.sales[0],productSummary:{itemCount:1,items:[{productId:id,name:'Original',quantity:0}]}}]}]) assert.equal(parseSalePage({...page,...bad}),null);
  assert.ok(parseSalePage({...page,total:'9007199254740994',offset:'9007199254740993'}));
  assert.ok(parseSalePage({...listing([]),total:'12',offset:'12'}));
});
