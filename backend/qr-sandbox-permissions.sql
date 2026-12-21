\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF current_database() NOT IN ('sgci_qr_acceptance_test','sgci_qr_local_test') OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' THEN
    RAISE EXCEPTION 'Se requiere la base aislada de aceptación QR';
  END IF;
END $$;
-- This database is exclusively for the test seller. Reject even direct Point preparation.
ALTER TABLE sgci.external_orders DROP CONSTRAINT IF EXISTS qr_acceptance_only;
ALTER TABLE sgci.external_orders ADD CONSTRAINT qr_acceptance_only CHECK(channel='QR' AND environment='test');
\ir qr-campaign.sql
REVOKE EXECUTE ON FUNCTION sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text) FROM sgci_qr_runtime;
GRANT SELECT ON sgci.qr_campaigns,sgci.qr_campaign_orders TO sgci_qr_runtime;
GRANT EXECUTE ON FUNCTION sgci.start_qr_campaign_payment(uuid,uuid,uuid,uuid),
  sgci.claim_external_dispatch(uuid,uuid), sgci.remember_external_identity(uuid,text),
  sgci.record_external_check(uuid,jsonb), sgci.consolidate_external_sale(uuid),
  sgci.resolve_late_approval(uuid,uuid,uuid) TO sgci_qr_runtime;
GRANT SELECT,INSERT,UPDATE ON sgci.external_adapter_state,sgci.external_command_attempts,sgci.external_poll_schedule,
  sgci.external_poll_accounts,sgci.external_reconciliation TO sgci_qr_runtime;
GRANT SELECT,INSERT ON sgci.external_refund_evidence TO sgci_qr_runtime;
GRANT SELECT ON sgci.external_incident_resolutions TO sgci_qr_runtime;
COMMIT;
