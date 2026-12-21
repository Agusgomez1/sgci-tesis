import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { createInitialAdministrator } from '../../src/auth/service.ts';

test('0020/0021 preserve historical external intent bytes, key, identity and occupancy; commercial role stays closed',async()=>{
  assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');
  const config=readDatabaseConfig(process.env);assert.match(config.database,/^sgci_[a-z0-9_]*test$/);
  const pool=createDatabasePool(config),directory=await mkdtemp(join(tmpdir(),'sgci-adapter-migration-'));
  try{
    await pool.query('DROP SCHEMA IF EXISTS sgci CASCADE');
    for(const name of (await readdir(new URL('../../migrations/',import.meta.url))).filter(n=>n<='0019_external_amount_precision.sql')){
      await writeFile(join(directory,name),await readFile(new URL('../../migrations/'+name,import.meta.url)));
    }
    await applyMigrations(pool,pathToFileURL(directory+'/'));
    await createInitialAdministrator(pool,'migration.local','Ficticio','Contraseña sintética de migración local');
    const actor=(await pool.query("SELECT id FROM sgci.users WHERE username='migration.local'")).rows[0].id;
    const product=randomUUID(),sale=randomUUID();
    await pool.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'MIGRATION','Ficticio','',100,0,2)",[product]);
    const revision=(await pool.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) id',[actor,sale,JSON.stringify([{productId:product,quantity:1}])])).rows[0].id;
    const order=(await pool.query("SELECT sgci.start_external_payment($1,$2,$3,'POINT','123','456','test','TERMINAL_LOCAL','DEBITO') id",[actor,sale,revision])).rows[0].id;
    await pool.query('SELECT sgci.claim_external_dispatch($1,$2)',[actor,order]);
    const historical=(await pool.query('SELECT sgci.record_external_check($1,$2::jsonb) id',[order,JSON.stringify({authentication:'AUTHENTICATED_QUERY',provider:'MERCADO_PAGO',channel:'POINT',accountId:'123',applicationId:'456',environment:'test',resourceId:'TERMINAL_LOCAL',externalId:'ORDhistorical',reference:sale,amount:'100.00',currency:'ARS',instrument:'DEBITO',outcome:'EXPIRED',resourceAvailable:false})])).rows[0].id;
    const checkedAt=(await pool.query('SELECT checked_at FROM sgci.external_checks WHERE id=$1',[historical])).rows[0].checked_at;
    const snapshot=async()=> (await pool.query(`SELECT to_jsonb(o) intent,to_jsonb(d) dispatch,to_jsonb(p) payment,to_jsonb(x) occupancy
      FROM sgci.external_orders o JOIN sgci.external_dispatch d ON d.order_id=o.id JOIN sgci.payments p ON p.id=o.payment_id
      JOIN sgci.external_occupancy x ON x.order_id=o.id WHERE o.id=$1`,[order])).rows;
    const before=await snapshot();assert.equal(before.length,1);
    assert.deepEqual(await applyMigrations(pool),['0020_local_adapter_commands.sql','0021_local_polling.sql','0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await snapshot(),before);assert.deepEqual(await applyMigrations(pool),[]);
    const tracking=(await pool.query('SELECT * FROM sgci.external_reconciliation WHERE order_id=$1',[order])).rows[0];
    assert.equal(tracking.first_check_id,historical);assert.equal(tracking.started_at.getTime(),checkedAt.getTime());
    assert.equal(tracking.deadline.getTime(),checkedAt.getTime()+86400000);assert.equal(tracking.attempts,0);
    const role=process.env.SGCI_TEST_APP_USER!;assert.match(role,/^sgci_[a-z0-9_]+$/);
    await pool.query((await readFile(new URL('../../permissions.sql',import.meta.url),'utf8')).replaceAll(':"app_role"','"'+role+'"'));
    for(const fn of ['start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text)','claim_external_dispatch(uuid,uuid)',
      'remember_external_identity(uuid,text)','record_external_check(uuid,jsonb)','consolidate_external_sale(uuid)','resolve_late_approval(uuid,uuid,uuid)']){
      assert.equal((await pool.query('SELECT has_function_privilege($1,$2,\'EXECUTE\') ok',[role,'sgci.'+fn])).rows[0].ok,false);
    }
    for(const table of ['external_adapter_state','external_command_attempts','external_poll_schedule','external_poll_accounts','external_reconciliation','external_refund_evidence','external_incident_resolutions']){
      assert.equal((await pool.query("SELECT has_table_privilege($1,$2,'INSERT,UPDATE,DELETE') ok",[role,'sgci.'+table])).rows[0].ok,false);
    }
  }finally{await pool.end();await rm(directory,{recursive:true});}
});
