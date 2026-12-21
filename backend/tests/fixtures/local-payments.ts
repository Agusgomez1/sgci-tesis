import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';

export async function installQrTestGrant(owner: Pool,role: string,grant: {campaignId: string}) {
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');
  assert.match(role,/^sgci_[a-z0-9_]+$/);
  await owner.query(await readFile(new URL('../../qr-campaign.sql',import.meta.url),'utf8'));
  await owner.query('GRANT SELECT ON sgci.qr_campaigns,sgci.qr_campaign_orders TO "'+role+'"');
  await owner.query('GRANT EXECUTE ON FUNCTION sgci.start_qr_campaign_payment(uuid,uuid,uuid,uuid) TO "'+role+'"');
  await owner.query('INSERT INTO sgci.qr_campaigns(id,manifest) VALUES($1,$2)',[grant.campaignId,grant]);
}

/** Test grants never belong to permissions.sql or application startup. */
export async function grantLocalPayments(owner: Pool, role: string) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(role, /^sgci_[a-z0-9_]+$/);
  const { rows } = await owner.query('SELECT current_database() name,host(inet_server_addr()) address');
  assert.match(rows[0].name, /^sgci_[a-z0-9_]*test$/); assert.equal(rows[0].address, '127.0.0.1');
  for (const signature of ['start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text)',
    'claim_external_dispatch(uuid,uuid)', 'remember_external_identity(uuid,text)',
    'record_external_check(uuid,jsonb)', 'consolidate_external_sale(uuid)', 'resolve_late_approval(uuid,uuid,uuid)']) {
    await owner.query(`GRANT EXECUTE ON FUNCTION sgci.${signature} TO "${role}"`);
  }
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.external_adapter_state,sgci.external_command_attempts,sgci.external_poll_schedule,sgci.external_poll_accounts TO "${role}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.external_reconciliation TO "${role}"`);
  await owner.query(`GRANT SELECT,INSERT ON sgci.external_refund_evidence TO "${role}"`);
  await owner.query(`GRANT SELECT ON sgci.external_incident_resolutions TO "${role}"`);
}
