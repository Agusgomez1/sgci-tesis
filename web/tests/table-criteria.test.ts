import assert from 'node:assert/strict';
import test from 'node:test';
import { TableCriteriaMemory, tableMetadata, tableRange, validTableText } from '../src/table-criteria.ts';
import { SessionStore } from '../src/session.ts';
import type { SessionResult } from '../src/api/session.ts';
import { parseProductTablePage } from '../src/api/products.ts';

test('criterios aislados por contexto y sesión, conservados al revalidar', async () => {
  const user = { userId: '00000000-0000-0000-0000-000000000001', username: 'admin', displayName: 'Admin', role: 'ADMINISTRADOR' as const,
    channel: 'WEB' as const, expiresAt: new Date(Date.now()+3600000).toISOString() };
  let result: SessionResult = { kind: 'authenticated', user };
  const store = new SessionStore({ verify: async () => result, login: async () => result, logout: async () => ({ kind: 'empty' }) });
  await store.verify(); const memory = new TableCriteriaMemory(store);
  try {
    const saved = { q: 'café', limit: 10, after: 'cursor', from: '2026-01-01', through: '2026-01-31' }; memory.set('catalog',saved);
    const original = { q: '', limit: 25, after: null, from: '2026-01-01', through: '2026-01-01' };
    memory.get('movements:first', original);
    assert.deepEqual(memory.get('movements:first', { ...original, through: '2026-01-02' }), original);
    assert.deepEqual(memory.get('stock-low'),{q:'',limit:25,after:null});
    store.suspend(); await store.verify(); assert.deepEqual(memory.get('catalog'),saved);
    result = {kind:'authenticated',user:{...user,expiresAt:new Date(Date.now()+7200000).toISOString()}};
    await store.verify(); assert.deepEqual(memory.get('catalog'),{q:'',limit:25,after:null});
    memory.set('catalog',saved); await store.logout(); assert.equal(memory.get('catalog').q,'');
    memory.set('catalog',saved); assert.equal(memory.get('catalog').q,'');
    await store.login('admin','unused'); memory.set('catalog',saved);
    result={kind:'authenticated',user:{...user,userId:'00000000-0000-0000-0000-000000000002'}};
    await store.verify(); assert.equal(memory.get('catalog').q,'');
  } finally { memory.dispose(); store.dispose(); }
});
test('metadatos coherentes, cursores acotados y contador exacto', () => {
  assert.equal(validTableText('😀'.repeat(120)),true); assert.equal(validTableText('a'.repeat(121)),false); assert.equal(validTableText('a\t'),false);
  const criteria={q:' café ',limit:25,after:null};
  const page={query:'café',limit:25,total:'26',offset:'0',next:'abc'};
  assert.deepEqual(tableMetadata(page,criteria,25),page);
  for(const patch of [{query:'otro'},{limit:100},{total:'24'},{offset:'1'},{total:26},{total:'26\n'},{next:'abc\n'},{next:''},{next:'a'.repeat(2049)},{next:null}])
    assert.equal(tableMetadata({...page,...patch},criteria,25),null);
  assert.equal(tableMetadata(page,{...criteria,after:'abc'},25),null);
  assert.equal(tableRange({total:'9007199254741020',offset:'9007199254740995'},25),'Mostrando 9007199254740996–9007199254741020 de 9007199254741020 resultados');
  assert.equal(tableRange({total:'0',offset:'0'},0),'Mostrando 0–0 de 0 resultados');
});
test('parser de tablas verifica filas, rol y bajo stock sin cambiar el contrato de selector', () => {
  const product={id:'00000000-0000-0000-0000-000000000001',code:'A',name:'Artículo',description:'',price:'1.25',minimumStock:2,stock:2,
    active:true,barcode:null,barcodeVersion:'0'};
  const criteria={q:'',limit:25,after:null}; const page={products:[product],next:null,total:'1',offset:'0',query:'',limit:25};
  assert.ok(parseProductTablePage(page,criteria,true,true));
  assert.equal(parseProductTablePage({...page,products:[{...product,active:false}]},criteria,false,false),null);
  assert.equal(parseProductTablePage({...page,products:[{...product,stock:3}]},criteria,true,true),null);
  assert.equal(parseProductTablePage({...page,products:[product,product],total:'2'},criteria,true,false),null);
});
