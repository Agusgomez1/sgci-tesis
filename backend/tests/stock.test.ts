import assert from 'node:assert/strict';
import test from 'node:test';
import { adjustmentInput, movementFilter, movementTableFilter } from '../src/stock/service.ts';
import { tableCursor } from '../src/shared/table-query.ts';

test('conteo y motivo validan límites sin admitir saldos, versiones ni responsables del cliente', () => {
  assert.deepEqual(adjustmentInput({ count: 0, reason: ' Conteo físico\nVerificado ' }), { count: 0, reason: 'Conteo físico\nVerificado' });
  assert.equal(adjustmentInput({ count: 2147483647, reason: '😀'.repeat(1000) }).count, 2147483647);
  for (const count of [-1, 0.5, '2', null, NaN, Infinity, 2147483648]) assert.throws(() => adjustmentInput({ count, reason: 'Conteo' }));
  for (const reason of ['', ' ', null, 'a\0b', '😀'.repeat(1001)]) assert.throws(() => adjustmentInput({ count: 1, reason }));
  for (const body of [null, [], { count: 1 }, { count: 1, reason: 'Conteo', stock: 0 }, { count: 1, reason: 'Conteo', version: '0' },
    { count: 1, reason: 'Conteo', responsibleId: 'otro' }]) assert.throws(() => adjustmentInput(body));
});

test('historial exige período válido y cursor bigint exacto, sin ampliar la página', () => {
  const range = { from: '2024-02-29', through: '2024-03-01' };
  assert.deepEqual(movementFilter(range), { ...range, after: undefined });
  assert.equal(movementFilter({ ...range, after: '9223372036854775807' }).after, '9223372036854775807');
  for (const values of [{}, { ...range, from: '2023-02-29' }, { ...range, through: '2024-02-28' }, { ...range, from: ['2024-02-29'] },
    ...['0', '-1', '1.5', '1e3', '9223372036854775808', ['2']].map(after => ({ ...range, after })),
    { ...range, limit: '1000' }]) assert.throws(() => movementFilter(values));
});
test('tabla de movimientos liga cursor a producto, período, texto y tamaño', () => {
  const id='00000000-0000-0000-0000-000000000001'; const range={from:'2024-02-29',through:'2024-03-01'};
  const filter=movementTableFilter(id,{...range,q:' Café ',limit:'25'});
  assert.equal(filter.term,'Café'); assert.equal(filter.limit,25); assert.equal(filter.after,null);
  const after=tableCursor(filter.scope,['9223372036854775807']);
  assert.equal(movementTableFilter(id,{...range,q:'Café',limit:'25',after}).after,'9223372036854775807');
  for (const patch of [{q:'otro'},{limit:'50'},{through:'2024-03-02'},{from:'2023-02-29'},{state:'A'},
    {after:tableCursor(filter.scope,['0'])},{after:tableCursor(filter.scope,[])},{after:tableCursor(filter.scope,['1','2'])}])
    assert.throws(()=>movementTableFilter(id,{...range,q:'Café',limit:'25',after,...patch}));
  assert.throws(()=>movementTableFilter('00000000-0000-0000-0000-000000000002',{...range,q:'Café',limit:'25',after}));
});
