// Disposable UI fixture only. These fabricated observations are NOT official payment evidence.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function seedExternalSales(pool, actorId) {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(process.env.PGDATABASE ?? '', /^sgci_[a-z0-9_]*test$/);
  const result = {};
  for (const [name,channel,instrument,outcome] of [['qr','QR',null,'APPROVED'],['debit','POINT','DEBITO','APPROVED'],
    ['credit','POINT','CREDITO','APPROVED'],['pending','POINT','DEBITO',null],['incident','QR',null,'CANCELLED']]) {
    const product = randomUUID(), sale = randomUUID(), resource = randomUUID();
    await pool.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,$2,$3,'Datos sintéticos de prueba local',2.50,0,10)", [product,'EXT-'+name,'Ficticio '+name]);
    const revision = (await pool.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) id',[actorId,sale,JSON.stringify([{productId:product,quantity:1}])])).rows[0].id;
    const order = (await pool.query('SELECT sgci.start_external_payment($1,$2,$3,$4,$5,$6,$7,$8,$9) id',[actorId,sale,revision,channel,'123','456','test',resource,instrument])).rows[0].id;
    if(name==='pending') await pool.query(`INSERT INTO sgci.external_poll_schedule(order_id,cycle_started_at,deadline,next_at,state,reason)
      VALUES($1,now(),now()+interval '30 seconds',now(),'SUSPENDED','NO_ID')`,[order]);
    if (outcome) {
      const observation = {authentication:'AUTHENTICATED_QUERY',provider:'MERCADO_PAGO',channel,accountId:'123',applicationId:'456',environment:'test',
        resourceId:resource,externalId:'synthetic_'+order,reference:sale,amount:'2.50',currency:'ARS',instrument,outcome,resourceAvailable:true};
      await pool.query('SELECT sgci.record_external_check($1,$2)',[order,JSON.stringify(observation)]);
      if (name === 'incident') await pool.query('SELECT sgci.record_external_check($1,$2)',[order,JSON.stringify({...observation,outcome:'APPROVED'})]);
      else await pool.query('SELECT sgci.consolidate_external_sale($1)',[order]);
    }
    result[name]=sale;
  }
  return result;
}
