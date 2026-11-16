import assert from 'node:assert/strict';
import test from 'node:test';
import { expenseInput, parseExpense, parseExpensePage } from '../src/api/expenses.ts';
import { displayPrice } from '../src/api/products.ts';

const id = '00000000-0000-0000-0000-000000000001';
const actor = { id, username: 'admin', displayName: 'Administrador' };
const expense = { id, spentOn: '2024-02-29', concept: 'Gasto de prueba', amount: '9007199254740993.01', currency: 'ARS',
  state: 'VIGENTE', registeredAt: '2026-11-13T12:00:00.000Z', responsible: actor, void: null };

test('gastos conserva importe exacto, fecha sin zona e identidad histórica, incluida la baja', () => {
  assert.deepEqual(parseExpense({ ...expense, secret: 'not retained' }), expense);
  assert.equal(displayPrice(expense.amount), 'ARS 9.007.199.254.740.993,01');
  const closed = { ...expense, state: 'BAJA', void: { registeredAt: '2026-11-13T13:00:00.000Z', responsible: actor } };
  assert.deepEqual(parseExpense(closed), closed);
  for (const change of [{ state: 'BAJA' }, { state: 'VIGENTE', void: closed.void }, { state: 'ACTIVO' },
    { state: 'BAJA', void: { ...closed.void, responsible: null } },
    { state: 'BAJA', void: { ...closed.void, registeredAt: '2020-01-01T00:00:00.000Z' } },
    { amount: 1.25 }, { amount: '0.00' }, { amount: '1.234' }, { currency: 'USD' }, { spentOn: '2023-02-29' },
    { spentOn: '0000-01-01' }, { responsible: { ...actor, id: 'invalid' } }]) assert.equal(parseExpense({ ...expense, ...change }), null);
  for (const date of ['0001-01-01', '9999-12-31']) assert.equal(parseExpense({ ...expense, spentOn: date })?.spentOn, date);
});
test('carga acepta coma decimal sin redondear y rechaza fechas, controles y cantidades inválidas', () => {
  const fields = { id, spentOn: '2024-02-29', concept: '  Electricidad  ', amount: '9007199254740993,01' };
  assert.deepEqual(expenseInput(fields), { ...fields, concept: 'Electricidad', amount: '9007199254740993.01' });
  for (const amount of ['0', '0.00', '-1', '1e3', '1.001', '1.000,00', 'NaN', '1'.repeat(101)]) assert.equal(expenseInput({ ...fields, amount }), null);
  for (const concept of [' ', 'a'.repeat(501), 'Luz\n', 'Luz\u0007', 'Luz\u007f']) assert.equal(expenseInput({ ...fields, concept }), null);
  for (const spentOn of ['2023-02-29', '0000-01-01', '2026-13-01']) assert.equal(expenseInput({ ...fields, spentOn }), null);
  assert.equal(expenseInput({ ...fields, concept: '💡'.repeat(500), amount: '0,01' })?.amount, '0.01');
});
test('listado de gastos rechaza páginas duplicadas, excesivas y cursores inválidos', () => {
  assert.deepEqual(parseExpensePage({ expenses: [], next: null }), { expenses: [], next: null });
  assert.deepEqual(parseExpensePage({ expenses: [expense], next: 'cursor_1' }), { expenses: [expense], next: 'cursor_1' });
  for (const value of [null, {}, { expenses: [expense] }, { expenses: [expense, expense], next: null },
    { expenses: [], next: 'cursor' }, { expenses: [expense], next: 'bad cursor' },
    { expenses: Array(101).fill(expense), next: null }]) assert.equal(parseExpensePage(value), null);
});
