import assert from 'node:assert/strict';
import test from 'node:test';
import { displayPrice, parseProduct, parseProductPage, parseProductSearchPage, productInput } from '../src/api/products.ts';

const id = '00000000-0000-0000-0000-000000000001';
const product = { id, code: 'A-1', name: 'Producto', description: '', price: '9007199254740993.99', minimumStock: 0, stock: 0, active: true, barcode: null, barcodeVersion: '0' };

test('T66 búsqueda valida término, activos, orden y cursor propio sin relajar catálogo', () => {
  const page = { products: [product], query: 'Producto', next: null };
  assert.deepEqual(parseProductSearchPage(page, ' Producto '), page);
  for (const invalid of [{ ...page, query: 'otro' }, { ...page, products: [{ ...product, active: false }] },
    { ...page, next: 'cursor' }, { ...page, next: 'a='.repeat(20) }, { ...page, products: [product, product] },
    { ...page, products: [{ ...product, id: '10000000-0000-0000-0000-000000000001' }, product] }]) assert.equal(parseProductSearchPage(invalid, 'Producto'), null);
  const products = Array.from({ length: 100 }, (_v,n) => ({ ...product, id: `00000000-0000-0000-0000-${String(n+1).padStart(12,'0')}` }));
  assert.ok(parseProductSearchPage({ products, query: '', next: 'opaque_cursor' }, ''));
  assert.equal(parseProductPage({ products, next: 'opaque_cursor' }), null);
});

test('catálogo valida identidad, importes exactos, unidades, actividad y páginas acotadas', () => {
  assert.deepEqual(parseProduct(product), product);
  assert.deepEqual(parseProductPage({ products: [product], next: null }), { products: [product], next: null });
  assert.deepEqual(parseProductPage({ products: [], next: null }), { products: [], next: null });
  for (const value of [null, {}, { ...product, stock: -1 }, { ...product, stock: 0.5 }, { ...product, minimumStock: 2147483648 },
    { ...product, price: 1.2 }, { ...product, price: '0.00' }, { ...product, price: '1.234' }, { ...product, active: 'true' }]) assert.equal(parseProduct(value), null);
  for (const value of [{ products: [product] }, { products: [product, product], next: null }, { products: [], next: id },
    { products: Array(101).fill(product), next: null }]) assert.equal(parseProductPage(value), null);
});

test('el catálogo conserva barras y versiones textuales exactas y rechaza respuestas incompletas', () => {
  for (const barcode of [null, '000Abc']) {
    const extended = { ...product, barcode, barcodeVersion: '9007199254740993' };
    assert.deepEqual(parseProduct(extended), extended);
    assert.deepEqual(parseProductPage({ products: [extended], next: null }), { products: [extended], next: null });
  }
  for (const barcode of [undefined, '', 123, 'ABC ', 'á', 'A\n']) assert.equal(parseProduct({ ...product, barcode }), null);
  for (const barcodeVersion of [undefined, null, 0, '-1', '01', '1\n', '9223372036854775808']) assert.equal(parseProduct({ ...product, barcodeVersion }), null);
});

test('entrada comercial preserva texto decimal, admite coma y no envía stock ni estado', () => {
  const fields = { code: ' A-1 ', name: ' Producto ', description: ' Detalle\nmultilínea ', price: '9007199254740993,99', minimumStock: '0', barcode: '' };
  assert.deepEqual(productInput(fields), { code: 'A-1', name: 'Producto', description: 'Detalle\nmultilínea', price: '9007199254740993.99', minimumStock: 0, barcode: null });
  assert.equal(displayPrice(product.price), 'ARS 9.007.199.254.740.993,99');
  assert.equal(displayPrice('0.01'), 'ARS 0,01');
  for (const price of ['0', '0.00', '-1', '1e3', '1.001', '1,000.00', 'NaN', '']) assert.equal(productInput({ ...fields, price }), null);
  for (const minimumStock of ['-1', '0.1', '2e3', '', '2147483648']) assert.equal(productInput({ ...fields, minimumStock }), null);
  for (const values of [{ code: ' ' }, { code: 'a\nb' }, { code: 'a'.repeat(65) }, { name: ' ' }, { name: 'a'.repeat(121) },
    { description: 'a'.repeat(2001) }]) assert.equal(productInput({ ...fields, ...values }), null);
  assert.equal(productInput({ ...fields, minimumStock: '2147483647' })?.minimumStock, 2147483647);
});

test('alta, retiro y edición de barras preservan formato exacto y versión revisada', () => {
  const fields = { code: 'A-1', name: 'Producto', description: '', price: '1,20', minimumStock: '0', barcode: '' };
  for (const barcode of ['0', '000abc', '000Abc', '-_.', 'A'.repeat(64)]) {
    const body = productInput({ ...fields, barcode });
    assert.equal(body?.barcode, barcode);
    assert.equal(Object.hasOwn(body!, 'expectedBarcodeVersion'), false);
    assert.equal(productInput({ ...fields, barcode }, '9007199254740993')?.expectedBarcodeVersion, '9007199254740993');
  }
  assert.equal(productInput(fields)?.barcode, null);
  assert.deepEqual(productInput(fields, '3'), { code: 'A-1', name: 'Producto', description: '', price: '1.20', minimumStock: 0, barcode: null, expectedBarcodeVersion: '3' });
  for (const barcode of [' ', ' A', 'A ', 'á', 'Ａ', 'A\n', 'A\r', 'A\t', 'A\0', 'A'.repeat(65), 'A/B']) assert.equal(productInput({ ...fields, barcode }), null);
  for (const version of ['', '01', '-1', '3\n', '9223372036854775808']) assert.equal(productInput(fields, version), null);
});

test('presentación ARS exacta de Fiscal, Ventas y ticket para decimales de hasta dos cifras', () => {
  assert.equal(displayPrice('0'), 'ARS 0,00');
  assert.equal(displayPrice('0.01'), 'ARS 0,01');
  assert.equal(displayPrice('1000.0'), 'ARS 1.000,00');
  assert.equal(displayPrice('1234567.5'), 'ARS 1.234.567,50');
  assert.equal(displayPrice('90071992547409.91'), 'ARS 90.071.992.547.409,91');
  assert.equal(displayPrice('100000000000000.01'), 'ARS 100.000.000.000.000,01');
});
