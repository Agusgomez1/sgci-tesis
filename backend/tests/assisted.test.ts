import test from 'node:test';
import assert from 'node:assert/strict';
import {partyInput,documentInput} from '../src/fiscal/assisted.ts';

const document={kind:'FACTURA',class:'B',point:1,number:12,date:'2026-12-08',cae:null,currency:'ARS',amount:'121.00',
  issuer:'00000000000',recipient:'00000001',revision:'00000000-0000-4000-8000-000000000001',original:null,previous:null,reason:null,confirmed:true};
test('registro asistido conserva los ceros de la identidad y centavos exactos',()=>{
  assert.equal(partyInput({name:' Receptor sintético ',identity:'00000001',condition:'CF'}).identity,'00000001');
  assert.equal(documentInput(document)[6],'121.00');
});
test('registro asistido rechaza fecha imposible, importe ambiguo y autorizaciones inventadas por el cliente',()=>{
  for(const change of [{currency:'USD'},{date:'2026-02-30'},{amount:121},{amount:'121.001'},{point:0},{number:1.1},{cae:'SIMULADO'},{training:true},{confirmed:false}]){
    assert.throws(()=>documentInput({...document,...change}));
  }
  assert.throws(()=>partyInput({name:'Comprador',condition:'RI',identity:'00000001'}));
});
