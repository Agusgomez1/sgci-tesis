import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { openLocalPaymentScope } from '../../src/payments/local-scope.ts';
import { OrdersProvider } from '../../src/payments/orders-provider.ts';
import { PaymentCommands } from '../../src/payments/commands.ts';
const require=createRequire(import.meta.url),{Pool}=require('pg');
assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');
assert.match(process.env.PGDATABASE??'',/^sgci_[a-z0-9_]*test$/);
const pool=new Pool(),[id,actor]=process.argv.slice(2),scope=await openLocalPaymentScope(pool);
const r=(await pool.query(`SELECT channel,account_id "accountId",application_id "applicationId",environment,resource_id "resourceId"
 FROM sgci.external_orders WHERE id=$1`,[id])).rows[0];
const provider=new OrdersProvider(pool,scope,r,{send:async()=>{process.exit(27);}},Date.now);
await new PaymentCommands(pool,scope).execute(id,'CREATE',provider,{userId:actor,role:'ADMINISTRADOR',channel:'WEB'});
process.exit(28);
