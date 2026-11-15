import assert from 'node:assert/strict';
import test from 'node:test';
import { displayPrice, parseProduct, parseProductPage, productInput } from '../src/api/products.ts';

const id = '00000000-0000-0000-0000-000000000001';
const product = { id, code: 'A-1', name: 'Producto', description: '', price: '9007199254740993.99', minimumStock: 0, stock: 0, active: true };

test('catálogo valida identidad, importes exactos, unidades, actividad y páginas acotadas', () => {
  assert.deepEqual(parseProduct(product), product);
  assert.deepEqual(parseProductPage({ products: [product], next: null }), { products: [product], next: null });
  assert.deepEqual(parseProductPage({ products: [], next: null }), { products: [], next: null });
  for (const value of [null, {}, { ...product, stock: -1 }, { ...product, stock: 0.5 }, { ...product, minimumStock: 2147483648 },
    { ...product, price: 1.2 }, { ...product, price: '0.00' }, { ...product, price: '1.234' }, { ...product, active: 'true' }]) assert.equal(parseProduct(value), null);
  for (const value of [{ products: [product] }, { products: [product, product], next: null }, { products: [], next: id },
    { products: Array(101).fill(product), next: null }]) assert.equal(parseProductPage(value), null);
});

test('el catálogo vigente acepta la extensión de barras sin cambiar su contrato ni enviar retiros', () => {
  for (const barcode of [null, '000Abc']) {
    const extended = { ...product, barcode, barcodeVersion: '9007199254740993' };
    assert.deepEqual(parseProduct(extended), product);
    assert.deepEqual(parseProductPage({ products: [extended], next: null }), { products: [product], next: null });
  }
  const body = productInput({ ...product, minimumStock: '0' });
  assert.ok(body); assert.equal(Object.hasOwn(body, 'barcode'), false);
});

test('entrada comercial preserva texto decimal, admite coma y no envía stock ni estado', () => {
  const fields = { code: ' A-1 ', name: ' Producto ', description: ' Detalle\nmultilínea ', price: '9007199254740993,99', minimumStock: '0' };
  assert.deepEqual(productInput(fields), { code: 'A-1', name: 'Producto', description: 'Detalle\nmultilínea', price: '9007199254740993.99', minimumStock: 0 });
  assert.equal(displayPrice(product.price), 'ARS 9.007.199.254.740.993,99');
  assert.equal(displayPrice('0.01'), 'ARS 0,01');
  for (const price of ['0', '0.00', '-1', '1e3', '1.001', '1,000.00', 'NaN', '']) assert.equal(productInput({ ...fields, price }), null);
  for (const minimumStock of ['-1', '0.1', '2e3', '', '2147483648']) assert.equal(productInput({ ...fields, minimumStock }), null);
  for (const values of [{ code: ' ' }, { code: 'a\nb' }, { code: 'a'.repeat(65) }, { name: ' ' }, { name: 'a'.repeat(121) },
    { description: 'a'.repeat(2001) }]) assert.equal(productInput({ ...fields, ...values }), null);
  assert.equal(productInput({ ...fields, minimumStock: '2147483647' })?.minimumStock, 2147483647);
});
