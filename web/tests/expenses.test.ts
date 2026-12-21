import assert from 'node:assert/strict';
import test from 'node:test';
import { expenseInput, parseExpense, parseExpensePage, parseExpenseTablePage } from '../src/api/expenses.ts';
import type { TableCriteria } from '../src/table-criteria.ts';
import { displayPrice } from '../src/api/products.ts';

const id = '00000000-0000-0000-0000-000000000001';
const actor = { id, username: 'admin', displayName: 'Administrador' };
const expense = { id, spentOn: '2024-02-29', concept: 'Gasto de prueba', amount: '9007199254740993.01', currency: 'ARS',
  state: 'VIGENTE', registeredAt: '2026-11-13T12:00:00.000Z', responsible: actor, void: null };

test('B2 normaliza la observación opcional y valida el detalle', () => {
  for (const notes of ['a','💡'.repeat(500)]) {
    assert.equal(expenseInput({...expense,observations:notes})?.observations,notes);
    assert.equal(parseExpense({...expense,observations:notes})?.observations,notes);
  }
  assert.equal(expenseInput({...expense,observations:' '})?.observations,undefined);
  assert.equal(parseExpense({...expense,observations:null})?.observations,null);
  assert.equal(expenseInput({...expense,observations:'a'.repeat(501)}),null);
  assert.equal(parseExpense({...expense,observations:1}),null);
});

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
test('tabla de gastos valida metadatos, estado, fechas DATE y orden histórico', () => {
  const criteria: TableCriteria = { q:' cafe ', limit:25, after:null, from:'2024-02-01', through:'2024-02-29', state:'VIGENTE' };
  const result={expenses:[expense],next:null,total:'1',offset:'0',limit:25,query:'cafe'};
  assert.deepEqual(parseExpenseTablePage(result,criteria),result);
  for(const patch of [{query:'otra'},{limit:100},{total:'2'},{offset:'1'},{next:'cursor'},
    {expenses:[{...expense,spentOn:'2024-03-01'}]}, {expenses:[{...expense,state:'BAJA',void:{registeredAt:expense.registeredAt,responsible:actor}}]}])
    assert.equal(parseExpenseTablePage({...result,...patch},criteria),null);
  const second={...expense,id:'00000000-0000-0000-0000-000000000002'};
  assert.ok(parseExpenseTablePage({...result,expenses:[second,expense],total:'2'},criteria));
  assert.equal(parseExpenseTablePage({...result,expenses:[expense,second],total:'2'},criteria),null);
  const older={...second,spentOn:'2024-02-01'};
  assert.ok(parseExpenseTablePage({...result,expenses:[expense,older],total:'2'},criteria));
  assert.equal(parseExpenseTablePage({...result,expenses:[older,expense],total:'2'},criteria),null);
  for(const date of ['0001-01-01','9999-12-31'])assert.ok(parseExpenseTablePage({...result,expenses:[{...expense,spentOn:date}]},{...criteria,from:date,through:date}));
});
