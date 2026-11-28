import assert from 'node:assert/strict';
import test from 'node:test';
import { SaleWorkspace } from '../src/sale-workspace.ts';
import { SessionStore } from '../src/session.ts';
import type { SessionResult } from '../src/api/session.ts';

const user = { userId: '00000000-0000-0000-0000-000000000001', username: 'admin', displayName: 'Admin', role: 'ADMINISTRADOR' as const,
  channel: 'WEB' as const, expiresAt: new Date(Date.now() + 3600000).toISOString() };
const line = { productId: '00000000-0000-0000-0000-000000000002', code: 'P', name: 'Producto', unitPrice: '1.25', quantity: 2 };
test('T63 revalidar sesión o navegar conserva identidad, líneas y escritura incierta', async () => {
  let result: SessionResult = { kind: 'authenticated', user };
  const store = new SessionStore({ verify: async () => result, login: async () => result, logout: async () => ({ kind: 'empty' }) });
  await store.verify(); let route = 'sale'; const workspace = new SaleWorkspace(store, () => route);
  try {
    const entry = workspace.edit('sale', [line], null); entry.attempted = true; entry.uncertain = true;
    route = 'history'; store.suspend(); await store.verify();
    assert.equal(workspace.newId, 'sale'); assert.equal(workspace.get('sale'), entry);
    assert.equal(entry.draft.items(), null); route = 'sale';
    assert.deepEqual(entry.draft.items(), [{ productId: line.productId, quantity: 2 }]);
    assert.equal(entry.uncertain, true);
    entry.draft.editQuantity(line.productId, '1.5'); route = 'history';
    store.suspend(); await store.verify(); route = 'sale';
    assert.equal(workspace.get('sale'), entry);
    assert.equal(entry.draft.getSnapshot().quantityEdits[line.productId], '1.5');
    assert.equal(entry.draft.items(), null); assert.equal(workspace.hasChanges(), true);
    result = { kind: 'authenticated', user: { ...user, userId: 'another-user' } }; await store.verify();
    assert.equal(workspace.get('sale'), undefined); assert.equal(workspace.newId, null);
    assert.equal(entry.draft.items(), null);
  } finally { workspace.dispose(); store.dispose(); }
});
test('T63 descartar, cerrar sesión y cambiar la sesión del mismo usuario no transfieren borradores', async () => {
  let result: SessionResult = { kind: 'authenticated', user };
  const store = new SessionStore({ verify: async () => result, login: async () => result, logout: async () => ({ kind: 'empty' }) });
  await store.verify(); const workspace = new SaleWorkspace(store, () => 'sale');
  try {
    const empty = workspace.edit('sale', [], null); empty.draft.setBarcode('000Abc'); assert.equal(workspace.hasChanges(), true);
    workspace.discard('sale'); assert.equal(workspace.hasChanges(), false);
    const editing = workspace.edit('sale', [line], 'saved-revision'); editing.draft.remove(line.productId);
    assert.equal(editing.draft.getSnapshot().lines.length, 0); assert.equal(workspace.hasChanges(), true);
    workspace.discard('sale'); assert.equal(workspace.hasChanges(), false);
    workspace.edit('sale', [line], null); assert.equal(workspace.hasChanges(), true);
    workspace.discard('sale'); assert.equal(workspace.hasChanges(), false);
    workspace.edit('sale', [line], null); await store.logout(); assert.equal(workspace.get('sale'), undefined);
    await store.login('admin', 'irrelevant'); workspace.edit('sale', [line], 'original-revision');
    result = { kind: 'authenticated', user: { ...user, expiresAt: new Date(Date.now() + 7200000).toISOString() } };
    await store.verify(); assert.equal(workspace.get('sale'), undefined);
  } finally { workspace.dispose(); store.dispose(); }
});
