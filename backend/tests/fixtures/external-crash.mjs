// Abrupt-process test only. No provider calls or secrets in output/arguments.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(new URL('../../package.json',import.meta.url));
const {Pool}=require('pg');
assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');
assert.match(process.env.PGDATABASE ?? '',/^sgci_[a-z0-9_]*test$/);
const pool=new Pool(); const [stage,id,actor]=process.argv.slice(2);
if(stage === 'claim') {
  const result=await pool.query('SELECT sgci.claim_external_dispatch($1,$2) attempt',[actor,id]);
  assert.ok(result.rows[0].attempt);
} else if(stage === 'approval') {
  const o=(await pool.query(`SELECT o.*,p.amount::text,p.currency,p.instrument FROM sgci.external_orders o JOIN sgci.payments p ON p.id=o.payment_id WHERE o.id=$1`,[id])).rows[0];
  const observation={authentication:'AUTHENTICATED_QUERY',provider:o.provider,channel:o.channel,accountId:o.account_id,applicationId:o.application_id,
    environment:o.environment,resourceId:o.resource_id,instrument:o.instrument,externalId:'crash_'+id,reference:o.external_reference,
    amount:o.amount,currency:o.currency,outcome:'APPROVED',resourceAvailable:true};
  await pool.query('SELECT sgci.record_external_check($1,$2)',[id,JSON.stringify(observation)]);
} else throw new Error('Unsupported stage');
process.exit(27); // Intentionally skip pool closure and any subsequent commercial consolidation.
