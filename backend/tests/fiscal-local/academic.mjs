import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parseSaleSummary } from '../../../mobile/src/sales.ts';

export async function verifyAcademic({ request, manager, clerk, mobile, period, today, owner, product, document }) {
  const json = async (...args) => (await request(...args)).json();
  await request(manager, '/cashiers');
  await request(clerk, '/cashiers', undefined, 403);
  const barcode = '/products/by-barcode?barcode=000001';
  const lookup = async () => (await json(clerk, barcode)).product;
  assert.equal((await lookup()).id, product);
  await request(clerk, '/products/by-barcode?barcode=1', undefined, 404);
  const low = (await json(manager, '/products/low-stock')).products.find(p => p.code === 'F-REP');
  assert.equal(low.stock, 2);
  await request(clerk, '/products/low-stock', undefined, 403);
  const { review } = await json(manager, '/stock/products/' + low.id + '/adjustments',
    { count: 7, reason: 'Conteo de ensayo' }, 201);
  await request(manager, '/stock/adjustments/' + review.id + '/confirm', { confirmed: true });
  assert.ok(!(await json(manager, '/products/low-stock')).products.some(p => p.id === low.id));

  const summary = async () => (await json(manager, '/summary' + period)).summary;
  const before = await summary();
  const expense = { id: randomUUID(), amount: '20.50', concept: 'Flete de ensayo', spentOn: today };
  await request(clerk, '/expenses', expense, 403);
  await request(manager, '/expenses', expense, 201);
  assert.equal((await summary()).expensesTotal, '20.50');

  const initial = (await lookup()).stock;
  for (const method of ['cash', 'qr']) {
    const id = randomUUID(), path = '/sales/' + id, fiscal = '/fiscal' + path;
    const body = { id, items: [{ productId: product, quantity: 1 }] };
    await request(mobile, '/sales', body, 403);
    const { sale } = await json(clerk, '/sales', body, 201);
    const start = { revisionId: sale.revisionId, accepted: true };
    await request(clerk, path + '/point/start', start, 404);
    let confirmed;
    if (method === 'cash') {
      const payment = (await json(clerk, path + '/cash-payment', start)).sale.payment;
      confirmed = (await json(clerk, path + '/cash-payment/receive', { paymentId: payment.id, received: true })).sale;
    } else {
      assert.equal((await json(clerk, path + '/qr')).qr.simulated, true);
      await request(clerk, path + '/qr/start', start);
      const deadline = Date.now() + 45000;
      do {
        await delay(1000);
        confirmed = (await json(clerk, path + '/qr')).sale;
      } while (confirmed.state === 'PENDIENTE' && Date.now() < deadline);
      assert.equal((await owner.query('SELECT count(*) FROM rehearsal.orders')).rows[0].count, '1');
    }
    assert.equal(confirmed.state, 'CONFIRMADA');
    assert.equal(confirmed.payment.state, 'APROBADO');
    assert.equal(confirmed.total, '121.00');
    assert.deepEqual(confirmed.assistedFiscal, { registered: false, training: true });
    assert.equal((await lookup()).stock, initial - 1);
    const party = { name: 'Receptor de ensayo', identity: document.recipient, condition: 'CF' };
    await request(clerk, fiscal + '/recipient', party, 204);
    const snapshot = await json(manager, fiscal);
    assert.equal(snapshot.issuer.name, 'Emisor posterior');
    const data = { ...document, issuer: snapshot.issuer.identity, revision: sale.revisionId, number: method === 'qr' ? 80 : 81, amount: confirmed.total };
    const invoice = await json(manager, fiscal + '/documents', data);
    await request(manager, path + '/refund', { paymentId: confirmed.payment.id, amount: confirmed.total,
      refundedOn: today, returned: true, reason: 'Ensayo sintético', receiptReference: 'Ensayo local', missingReceiptReason: null });
    await request(manager, fiscal + '/documents', { ...data, kind: 'NC', original: invoice.id });
    await request(manager, fiscal + '/annul', { confirmed: true }, 204);
    const history = parseSaleSummary((await json(mobile, path)).sale);
    assert.equal(history.state, 'ANULADA');
    assert.equal(history.assistedFiscal.registered, true);
    assert.equal((await json(mobile, fiscal + '/history')).documents[1].original, invoice.id);
    assert.equal((await lookup()).stock, initial);
    const { movements } = await json(manager, '/stock/products/' + product + '/movements' + period);
    assert.deepEqual(movements.filter(m => m.saleId === id).map(m => m.type), ['ANULACION', 'VENTA']);
    assert.equal((await summary()).salesTotal, before.salesTotal);
  }
  console.log('Instalación académica · roles, escaneo por API, ajuste, gastos, efectivo, QR sustituido, Fiscal y Mobile conformes.');
}
