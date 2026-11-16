import assert from 'node:assert/strict';
import test from 'node:test';
import { expenseCursor, expenseFilter, expenseInput } from '../src/expenses/input.ts';

const id = '00000000-0000-0000-0000-000000000001';
test('gastos: importe exacto, fecha de calendario, concepto y campos estrictos', () => {
  const valid = { id, spentOn: '2024-02-29', concept: '  Luz  ', amount: '9007199254740993.1' };
  assert.deepEqual(expenseInput(valid), { ...valid, concept: 'Luz', amount: '9007199254740993.10' });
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
