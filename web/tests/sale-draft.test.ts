import assert from 'node:assert/strict';
import test from 'node:test';
import { SaleDraft, draftTotal, lineSubtotal } from '../src/sale-draft.ts';
import { parseBarcodeProduct } from '../src/api/products.ts';
import type { Product, ProductResult } from '../src/api/products.ts';

const product: Product = { id: '00000000-0000-0000-0000-000000000001', code: 'INTERNO', name: 'Producto', description: '',
  price: '1.25', minimumStock: 0, stock: 7, active: true, barcode: '000Abc', barcodeVersion: '1' };
function deferred() {
  let resolve!: (value: ProductResult<Product>) => void;
  const promise = new Promise<ProductResult<Product>>(done => { resolve = done; });
  return { promise, resolve };
}

test('motivos comerciales se conservan al navegar y se retiran solo en las filas editadas, sin cambios automáticos', () => {
  let current = true;
  const other = { ...product, id: '00000000-0000-0000-0000-000000000002', code: 'OTRO' };
  const draft = new SaleDraft([], async () => ({ kind: 'data', value: product }), () => current, () => assert.fail());
  draft.add(product, 5); draft.add(other, 2);
  const validation = { phase: 'PREPARE' as const, revisionId: null, observedAt: '2026-11-23T15:00:00.000Z', issues: [
    { reason: 'INSUFFICIENT_STOCK' as const, productId: product.id, requested: 5, available: 3 },
    { reason: 'PRODUCT_UNAVAILABLE' as const, productId: other.id },
  ] };
  draft.setValidation(validation); const items = draft.items();
  draft.setBarcode('000Abc'); draft.setBarcode(''); draft.acknowledgeErrors(); draft.cancelPending();
  assert.deepEqual(draft.getSnapshot().validation, validation); assert.deepEqual(draft.items(), items);
  current = false; draft.setValidation(null); assert.deepEqual(draft.getSnapshot().validation, validation);
  current = true; draft.editQuantity(product.id, '3');
  assert.deepEqual(draft.getSnapshot().validation?.issues, [validation.issues[1]]);
  draft.confirmQuantity(product.id); draft.remove(other.id); assert.equal(draft.getSnapshot().validation, null);
  assert.deepEqual(draft.items(), [{ productId: product.id, quantity: 3 }]);
  draft.setValidation(validation); draft.adjust(product.id, 1); assert.equal(draft.getSnapshot().validation?.issues.length, 1);
  draft.setValidation(validation); draft.add(product, 1); assert.equal(draft.getSnapshot().validation?.issues.length, 1);
});
test('consulta exacta exige producto activo, código textual coincidente y contrato completo', () => {
  assert.deepEqual(parseBarcodeProduct({ product }, '000Abc'), product);
  for (const barcode of ['Abc', '000abc', '000Abc ', '', 'INTERNO']) assert.equal(parseBarcodeProduct({ product }, barcode), null);
  for (const value of [{ product: { ...product, active: false } }, { product: { ...product, barcode: null } }, {}, null,
    { products: [product, product] }, { product: { ...product, barcodeVersion: undefined } }]) assert.equal(parseBarcodeProduct(value, '000Abc'), null);
});
test('lecturas rápidas fuera de orden y selección manual acumulan una unidad por intención', async () => {
  const calls = [deferred(), deferred(), deferred()]; let index = 0;
  const other = { ...product, id: '00000000-0000-0000-0000-000000000002', barcode: 'B', code: 'B' };
  const draft = new SaleDraft([], () => calls[index++]!.promise, () => true, () => assert.fail());
  const reads = [draft.scan('000Abc'), draft.scan('000Abc'), draft.scan('B')];
  assert.equal(draft.getSnapshot().pending, 3); assert.equal(draft.items(), null);
  assert.equal(draft.add(product, 2), true);
  calls[2]!.resolve({ kind: 'data', value: other }); await reads[2];
  draft.remove(product.id); assert.equal(draft.getSnapshot().lines[0]?.quantity, 2);
  calls[0]!.resolve({ kind: 'data', value: product }); await reads[0];
  assert.equal(draft.getSnapshot().lines[0]?.quantity, 3);
  calls[1]!.resolve({ kind: 'data', value: product }); await reads[1];
  assert.deepEqual(draft.items(), [{ productId: product.id, quantity: 4 }, { productId: other.id, quantity: 1 }]);
});

test('cada rechazo queda pendiente de revisión incluso después de otras lecturas exitosas', async () => {
  const responses: ProductResult<Product>[] = [{ kind: 'http-error', status: 404, code: 'PRODUCT_BARCODE_UNAVAILABLE' },
    { kind: 'http-error', status: 409, code: 'PRODUCT_BARCODE_AMBIGUOUS' }, { kind: 'timeout' }, { kind: 'offline' },
    { kind: 'data', value: { ...product, active: false } }, { kind: 'data', value: { ...product, barcode: 'otro' } }];
  let index = 0;
  const draft = new SaleDraft([], async () => responses[index++]!, () => true, () => assert.fail());
  for (const invalid of ['', 'ABC ', ' A', 'á', 'A\n', 'A\t', 'A'.repeat(65)]) await draft.scan(invalid);
  assert.equal(index, 0);
  for (let n = 0; n < responses.length; n++) await draft.scan('000Abc');
  assert.equal(draft.getSnapshot().errors.length, 13); assert.equal(draft.getSnapshot().lines.length, 0);
  draft.add(product, 1); assert.equal(draft.items(), null);
  draft.acknowledgeErrors(); assert.deepEqual(draft.items(), [{ productId: product.id, quantity: 1 }]);
});
test('el límite de unidades no pierde el detalle; cambiar o reutilizar barras no reasigna UUID', async () => {
  let target = product;
  const draft = new SaleDraft([], async () => ({ kind: 'data', value: target }), () => true, () => assert.fail());
  draft.add(product, 2147483647); await draft.scan('000Abc');
  assert.equal(draft.getSnapshot().errors.length, 1);
  assert.equal(draft.getSnapshot().lines[0]?.quantity, 2147483647); draft.acknowledgeErrors();
  assert.equal(draft.add(product, 0.5), false); assert.equal(draft.add(product, -1), false);
  target = { ...product, id: '00000000-0000-0000-0000-000000000002', code: 'SEGUNDO' };
  await draft.scan('000Abc');
  assert.deepEqual(draft.getSnapshot().lines.map(l => [l.productId, l.quantity]), [[product.id, 2147483647], [target.id, 1]]);
});
test('salir del editor cancela y descarta respuestas aunque el transporte ignore abort', async () => {
  const late = deferred(); let signal!: AbortSignal;
  const draft = new SaleDraft([], (_barcode, s) => { signal = s; return late.promise; }, () => true, () => assert.fail());
  const reading = draft.scan('000Abc'); draft.cancelPending(); assert.equal(signal.aborted, true);
  late.resolve({ kind: 'data', value: product }); await reading;
  assert.equal(draft.getSnapshot().pending, 0); assert.equal(draft.getSnapshot().lines.length, 0);
  assert.match(draft.getSnapshot().errors[0]!.message, /interrumpida/);
});
test('cambio de sesión/ruta y denegación descartan todas las respuestas pendientes', async () => {
  let current = true; let denied = 0;
  const late = deferred(); const draft = new SaleDraft([], () => late.promise, () => current, () => denied++);
  const read = draft.scan('000Abc'); current = false; late.resolve({ kind: 'data', value: product }); await read;
  assert.equal(draft.items(), null); assert.equal(draft.getSnapshot().lines.length, 0);
  const calls = [deferred(), deferred()]; let index = 0;
  const revoked = new SaleDraft([], () => calls[index++]!.promise, () => true, () => denied++);
  const reads = [revoked.scan('000Abc'), revoked.scan('000Abc')];
  calls[0]!.resolve({ kind: 'http-error', status: 401 }); await reads[0];
  calls[1]!.resolve({ kind: 'data', value: product }); await reads[1];
  assert.equal(denied, 1); assert.equal(revoked.getSnapshot().lines.length, 0);
});

test('T67 cantidad absoluta, edición pendiente, límites y controles preservan el borrador', async () => {
  const draft = new SaleDraft([], async () => ({ kind: 'data', value: product }), () => true, () => assert.fail());
  draft.add(product, 3);
  for (const text of ['0','-1','1.5','2147483648','1e2','']) {
    draft.editQuantity(product.id, text); assert.equal(draft.confirmQuantity(product.id), false);
    assert.equal(draft.getSnapshot().quantityEdits[product.id], text); assert.equal(draft.items(), null);
    assert.equal(draft.getSnapshot().lines[0]!.quantity, 3); draft.adjust(product.id, 1);
    assert.equal(draft.getSnapshot().lines[0]!.quantity, 3);
  }
  draft.cancelPending(); assert.equal(draft.getSnapshot().quantityEdits[product.id], '');
  draft.editQuantity(product.id, '5'); assert.equal(draft.items(), null); assert.equal(draft.confirmQuantity(product.id), true);
  assert.equal(draft.getSnapshot().lines[0]!.quantity, 5); await draft.scan('000Abc');
  assert.equal(draft.getSnapshot().lines[0]!.quantity, 6);
  for (let n = 0; n < 8; n++) draft.adjust(product.id, -1);
  assert.equal(draft.getSnapshot().lines[0]!.quantity, 1); draft.adjust(product.id, 1);
  assert.equal(draft.getSnapshot().lines[0]!.quantity, 2);
  draft.editQuantity(product.id, 'invalid'); draft.remove(product.id);
  assert.deepEqual(draft.getSnapshot().quantityEdits, {}); assert.equal(draft.items(), null);
});

test('última respuesta publica unidades y pendiente conjuntamente; errores no desaparecen tras un éxito', async () => {
  const a = deferred(); const bad = deferred(); const b = deferred(); const calls = [a,bad,b]; let index = 0;
  const draft = new SaleDraft([], () => calls[index++]!.promise, () => true, () => assert.fail());
  const reads = [draft.scan('000Abc'), draft.scan('X'), draft.scan('000Abc')];
  const observations: Array<{ pending: number; quantity: number; errors: number; ready: boolean }> = [];
  draft.subscribe(() => observations.push({ pending: draft.getSnapshot().pending, quantity: draft.getSnapshot().lines[0]?.quantity ?? 0, errors: draft.getSnapshot().errors.length, ready: draft.items() !== null }));
  b.resolve({ kind: 'data', value: product }); await reads[2];
  bad.resolve({ kind: 'http-error', status: 404, code: 'PRODUCT_BARCODE_UNAVAILABLE' }); await reads[1];
  a.resolve({ kind: 'data', value: product }); await reads[0];
  assert.deepEqual(observations.at(-1), { pending: 0, quantity: 2, errors: 1, ready: false });
  assert.ok(observations.every(s => s.pending > 0 || s.quantity === 2));
  draft.acknowledgeErrors(); assert.deepEqual(draft.items(), [{ productId: product.id, quantity: 2 }]);
});

test('importes API exactos en centavos, precios posteriores provisionales y ninguna invención', () => {
  const draft = new SaleDraft([], async () => ({ kind: 'offline' }), () => true, () => assert.fail());
  assert.equal(draft.add({ ...product, price: '0.10' }, 3), true);
  assert.equal(lineSubtotal(draft.getSnapshot().lines[0]!), '0.30'); assert.equal(draftTotal(draft.getSnapshot().lines), '0.30');
  const other = { ...product, id: 'other', price: '9007199254740993.31' };
  draft.add(other, 2); assert.equal(draftTotal(draft.getSnapshot().lines), '18014398509481986.92');
  draft.add({ ...product, price: '0.20' }, 1); assert.equal(draft.getSnapshot().lines[0]!.unitPrice, '0.20');
  assert.equal(draftTotal(draft.getSnapshot().lines), '18014398509481987.42');
  for (const price of ['', '0.00', '-1.00', 'NaN', '1.234']) assert.equal(draft.add({ ...product, price }, 1), false);
});
