import assert from 'node:assert/strict';
import test from 'node:test';
import { SaleDraft } from '../src/sale-draft.ts';
import { parseBarcodeProduct } from '../src/api/products.ts';
import type { Product, ProductResult } from '../src/api/products.ts';

const product: Product = { id: '00000000-0000-0000-0000-000000000001', code: 'INTERNO', name: 'Producto', description: '',
  price: '1.25', minimumStock: 0, stock: 7, active: true, barcode: '000Abc', barcodeVersion: '1' };
function deferred() {
  let resolve!: (value: ProductResult<Product>) => void;
  const promise = new Promise<ProductResult<Product>>(done => { resolve = done; });
  return { promise, resolve };
}
test('consulta exacta exige producto activo, código textual coincidente y contrato completo', () => {
  assert.deepEqual(parseBarcodeProduct({ product }, '000Abc'), product);
  for (const barcode of ['Abc', '000abc', '000Abc ', '', 'INTERNO']) assert.equal(parseBarcodeProduct({ product }, barcode), null);
  for (const value of [{ product: { ...product, active: false } }, { product: { ...product, barcode: null } }, {}, null,
    { products: [product, product] }, { product: { ...product, barcodeVersion: undefined } }]) assert.equal(parseBarcodeProduct(value, '000Abc'), null);
});
test('lecturas rápidas fuera de orden y selección manual acumulan sin pérdida por UUID', async () => {
  const calls = [deferred(), deferred(), deferred()]; let index = 0;
  const draft = new SaleDraft([], () => calls[index++]!.promise, () => true, () => assert.fail());
  const reads = [draft.scan('000Abc'), draft.scan('000Abc'), draft.scan('000Abc')];
  assert.equal(draft.getSnapshot().pending, 3); assert.equal(draft.items(), null);
  assert.equal(draft.add(product, 2), true);
  calls[2]!.resolve({ kind: 'data', value: product }); await reads[2];
  draft.remove(product.id); assert.equal(draft.getSnapshot().lines[0]?.quantity, 3);
  calls[0]!.resolve({ kind: 'data', value: product }); await reads[0];
  calls[1]!.resolve({ kind: 'data', value: product }); await reads[1];
  assert.deepEqual(draft.items(), [{ productId: product.id, quantity: 5 }]);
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
  assert.equal(draft.getSnapshot().lines[0]?.quantity, 2147483647); assert.equal(draft.getSnapshot().errors.length, 1);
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
  assert.deepEqual(draft.getSnapshot(), { lines: [], pending: 0, errors: [] });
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
