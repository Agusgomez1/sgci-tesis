import assert from 'node:assert/strict';
import pg from 'pg';
import {seedAssisted} from '../../../tools/demo/assisted-fixtures.mjs';

export async function verify(config,{ownerPass,password},directory) {
 const owner=new pg.Pool({...config,user:'sgci_asistida_owner',password:ownerPass});
 const qr=config.database==='sgci_qr_local_test';
 const runtime=new pg.Pool({...config,user:qr?'sgci_qr_runtime':'sgci_asistida_runtime',password});
 try{
   const {sales,admin,cashier,product}=await seedAssisted(owner);
   const [a,b]=sales;
   const recipient={name:'Comprador sintético',identity:'00000001',condition:'CF'};
   const prepare=(actor,s)=>runtime.query('SELECT sgci.assisted_set_recipient($1,$2,$3)',[actor,s.id,recipient]);
   await assert.rejects(prepare(cashier,b),{code:'P2003'});
   await prepare(cashier,a);await prepare(admin,b);
   const call=(args)=>runtime.query('SELECT sgci.assisted_register($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) id',args).then(q=>q.rows[0].id);
   const today=(await owner.query("SELECT (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date::text AS business_day")).rows[0].business_day;
   const fields=[admin,a.id,'FACTURA','B',1,1,today,null,a.amount,'00000000000','00000001',a.revision,null,null,null];
   async function rejectsAt(i,v,code){const args=[...fields];args[i]=v;await assert.rejects(call(args),{code});}
   await rejectsAt(0,cashier,'P2003');await rejectsAt(8,'120.99','P2001');await rejectsAt(7,'00000000000000','P2001');await rejectsAt(9,'00000000001','P2001');
   await rejectsAt(10,'00000002','P2001');await rejectsAt(3,'A','P2001');
   const [first,second]=await Promise.all([call(fields),call(fields)]);assert.equal(first,second);
   const conflict=[...fields];conflict[1]=b.id;conflict[8]=b.amount;conflict[11]=b.revision;
   await assert.rejects(call(conflict),{code:'P2102'});
   const correction=[...fields];correction[5]=2;correction[13]=first;correction[14]='Corrección de transcripción sintética';
   const corrected=await call(correction);assert.notEqual(corrected,first);
   await assert.rejects(runtime.query('UPDATE sgci.assisted_documents SET number=99'),{code:'42501'});
   await owner.query("UPDATE sgci.products SET name='Catálogo posterior' WHERE id=$1",[product]);
   await owner.query("SELECT sgci.assisted_set_issuer($1,'Emisor posterior','00000000001')",[admin]);
   const doc=(await owner.query('SELECT snapshot,training,cae FROM sgci.assisted_documents WHERE id=$1',[corrected])).rows[0];
   assert.equal(doc.training,true);assert.equal(doc.cae,null);assert.equal(doc.snapshot.issuer.name,'Emisor de ensayo');
   assert.equal(doc.snapshot.amounts.lines[0].name,'Cuaderno de ensayo');
   const annul=()=>runtime.query('SELECT sgci.assisted_annul($1,$2)',[admin,a.id]);
   await assert.rejects(annul(),{code:'P2102'});
   const nc=[...fields];nc[2]='NC';nc[12]=first;
   await assert.rejects(call(nc),{code:'P2102'});nc[12]=corrected;
   const note=await call(nc);
   await assert.rejects(annul(),{code:'P2102'});
   await runtime.query("SELECT sgci.record_refund($1,$2,$3,$4,$5,'Devolución sintética',true,NULL,NULL)",[admin,a.id,a.payment,a.amount,today]);
   const count=async()=>Number((await owner.query("SELECT count(*) FROM sgci.stock_movements WHERE sale_id=$1 AND type='ANULACION'",[a.id])).rows[0].count);
   await owner.query("CREATE FUNCTION sgci.simulate_rollback() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rollback'; END $$; CREATE TRIGGER rollback_stock AFTER INSERT ON sgci.stock_movements FOR EACH ROW EXECUTE FUNCTION sgci.simulate_rollback()");
   await assert.rejects(annul(),{code:'P0001'});assert.equal(await count(),0);
   await owner.query('DROP TRIGGER rollback_stock ON sgci.stock_movements');
   await Promise.all([annul(),annul()]);assert.equal(await count(),1);
   assert.equal((await owner.query('SELECT state FROM sgci.sales WHERE id=$1',[a.id])).rows[0].state,'ANULADA');
   assert.equal((await owner.query('SELECT state FROM sgci.payments WHERE id=$1',[a.payment])).rows[0].state,'APROBADO');
   nc[13]=note;nc[14]='Corrección posterior';nc[5]=5;
   await assert.rejects(call(nc),{code:'P2102'});
   await assert.rejects(runtime.query("SELECT sgci.restore_annulled_stock($1,$2,$3,'x')",[admin,a.id,a.revision]),{code:'42501'});
   const receiverA={name:'Sociedad sintética',condition:'RI',identity:'00000000002'};
   await runtime.query('SELECT sgci.assisted_set_recipient($1,$2,$3)',[admin,b.id,receiverA]);
   const invoiceA=[...fields];invoiceA[1]=b.id;invoiceA[3]='A';invoiceA[8]=b.amount;invoiceA[10]=receiverA.identity;invoiceA[11]=b.revision;
   const originalA=await call(invoiceA);
   const cross=[...invoiceA];cross[2]='NC';cross[12]=corrected;await assert.rejects(call(cross),{code:'P2102'});
   assert.ok(originalA);
   const {verifyAssistedChannels}=await import('./assisted-channels.mjs');
   await verifyAssistedChannels({owner,sales,admin,cashier,product,directory,today,qr});
   if(qr)return;
   const {verifyExternal}=await import('./external.mjs');
   await verifyExternal(config,{ownerPass,password},directory);
   console.log('Registro asistido sintético: correlación, concurrencia, corrección histórica y permisos SQL conformes.');
 }finally{await runtime.end();await owner.end();}
}
