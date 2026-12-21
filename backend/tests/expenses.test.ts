import assert from 'node:assert/strict';
import test from 'node:test';
import { expenseCursor, expenseFilter, expenseInput, expenseTableFilter } from '../src/expenses/input.ts';
import { tableCursor } from '../src/shared/table-query.ts';

const id = '00000000-0000-0000-0000-000000000001';
test('gastos: importe exacto, fecha de calendario, concepto y campos estrictos', () => {
  const valid = { id, spentOn: '2024-02-29', concept: '  Luz  ', amount: '9007199254740993.1' };
  assert.deepEqual(expenseInput(valid), { ...valid, observations: null, concept: 'Luz', amount: '9007199254740993.10' });
  for (const change of [{ id: 'sql' }, { spentOn: '2023-02-29' }, { spentOn: '0000-01-01' },
    { spentOn: '2024-02-29T00:00:00Z' }, { concept: '' }, { concept: ' '.repeat(10) }, { concept: 'a'.repeat(501) },
    { concept: 'Luz\n' }, { concept: 'Luz\0' }, { amount: 1.25 }, { amount: '0' }, { amount: '-1' },
    { amount: '1.001' }, { amount: '1e2' }, { amount: 'NaN' }, { amount: '1,25' }, { currency: 'USD' },
    { responsibleId: id }, { active: true }, { category: 'otros' }]) {
    assert.throws(() => expenseInput({ ...valid, ...change }), { code: 'INVALID_INPUT' });
  }
  for (const value of [null, [], {}, { ...valid, amount: undefined }]) assert.throws(() => expenseInput(value), { code: 'INVALID_INPUT' });
  for (const spentOn of ['0001-01-01', '9999-12-31']) assert.equal(expenseInput({ ...valid, spentOn }).spentOn, spentOn);
  assert.equal(expenseInput({ ...valid, concept: '💡'.repeat(500), amount: '0.01' }).concept.length, 1000);
});

test('observaciones: omisión, normalización y longitud Unicode', () => {
  const data={id,spentOn:'2026-01-01',concept:'Luz',amount:'15'};
  for(const observations of [undefined,null,'','  ']) assert.equal(expenseInput({...data,observations}).observations,null);
  assert.equal(expenseInput({...data,observations:' a '}).observations,'a');
  const notes='💡'.repeat(500);
  assert.equal(expenseInput({...data,observations:notes}).observations,notes);
  for(const observations of [1,{},false,notes+'x','x\r','\ud800']) assert.throws(()=>expenseInput({...data,observations}),{code:'INVALID_INPUT'});
});

test('gastos: período inclusivo y cursor ligado a fecha y estado, con límites de tamaño', () => {
  const query = { from: '2024-02-01', through: '2024-02-29', state: 'VIGENTE' };
  const filter = expenseFilter(query);
  const cursor = expenseCursor(filter, { id, spent_on: '2024-02-29' });
  assert.deepEqual(expenseFilter({ ...query, after: cursor }).after, { id, spentOn: '2024-02-29' });
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  for (const value of [{}, { ...query, from: '2024-03-01' }, { ...query, through: '2023-02-29' },
    { ...query, state: ['VIGENTE'] }, { ...query, state: 'ACTIVO' }, { ...query, limit: 1000 }, { ...query, from: [query.from] },
    { ...query, after: cursor, state: 'BAJA' }, { ...query, after: cursor, from: '2024-01-01' }]) {
    assert.throws(() => expenseFilter(value), { code: 'INVALID_INPUT' });
  }
  for (const after of ['', 'a'.repeat(513), cursor + '=', [cursor], encode(null), encode([query.from, query.through, query.state, '2024-02-30', id]),
    encode([query.from, query.through, query.state, '2024-01-31', id]), encode([query.from, query.through, query.state, '2024-02-28', 'sql'])]) {
    assert.throws(() => expenseFilter({ ...query, after }), { code: 'INVALID_INPUT' });
  }
  assert.equal(expenseFilter({ from: query.from, through: query.from }).state, null);
});
test('tablas de gastos: cursor vinculado a fecha, estado, término y tamaño', () => {
  const query={from:'2024-02-01',through:'2024-02-29',state:'BAJA',q:' Café ',limit:'25'};
  const filter=expenseTableFilter(query);assert.equal(filter.term,'Café');assert.equal(filter.limit,25);assert.equal(filter.after,null);
  const after=tableCursor(filter.scope,['2024-02-29',id]);assert.deepEqual(expenseTableFilter({...query,after}).after,{spentOn:'2024-02-29',id});
  for(const patch of [{q:'otro'},{state:'VIGENTE'},{limit:'100'},{through:'2024-03-01'},{foo:'x'},
    {after:tableCursor(filter.scope,['2024-02-30',id])},{after:tableCursor(filter.scope,['2024-01-31',id])},
    {after:tableCursor(filter.scope,['2024-02-29','bad'])},{after:tableCursor(filter.scope,[])}])
    assert.throws(()=>expenseTableFilter({...query,after,...patch}),{code:'INVALID_INPUT'});
});
