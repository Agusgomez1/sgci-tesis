import assert from 'node:assert/strict';
import test from 'node:test';
import { tableCursor, tablePosition, tableQuery } from '../src/shared/table-query.ts';

test('consulta de tablas: límites, recorte Unicode y controles rechazados', () => {
  assert.deepEqual(tableQuery({}), { term: '', limit: 100 });
  assert.deepEqual(tableQuery({ q: ' Café ', limit: '25' }), { term: 'Café', limit: 25 });
  assert.equal(tableQuery({ q: '😀'.repeat(120) }).term.length, 240);
  for (const q of [null, [], {}, 1, 'a'.repeat(121), '\n', 'a\t', '\u007f', '\u0085']) assert.throws(() => tableQuery({ q }));
  for (const limit of [null, 25, ['25'], '025', '0', '101', '25.0', ' 25']) assert.throws(() => tableQuery({ limit }));
  for (const limit of ['10', '25', '50', '100']) assert.equal(tableQuery({ limit }).limit, Number(limit));
});
test('cursor de tablas: canónico, versionado y vinculado a todos los filtros', () => {
  const scope = ['products', false, true, '😀'.repeat(120), 25];
  const encoded = tableCursor(scope, ['00000000-0000-0000-0000-000000000001']);
  assert.ok(encoded.length > 512); assert.deepEqual(tablePosition(encoded, scope), ['00000000-0000-0000-0000-000000000001']);
  assert.equal(tablePosition(undefined, scope), null);
  for (const value of ['', null, [], 'x'.repeat(2049), encoded + '=', Buffer.from('[2,[],[]]').toString('base64url'),
    Buffer.from(JSON.stringify([1, scope, [1]])).toString('base64url')]) assert.throws(() => tablePosition(value, scope));
  assert.throws(() => tablePosition(encoded, [...scope, 'different']));
});
