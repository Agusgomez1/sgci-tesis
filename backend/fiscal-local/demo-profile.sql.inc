-- Installed only in a fresh unified fixture, after the fiscal scripts and before seeding.
DO $$ BEGIN
  IF current_database()<>'sgci_demo_unificada_test' OR current_user<>'sgci_demo_owner'
     OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR EXISTS (SELECT FROM sgci.sales)
     OR EXISTS (SELECT FROM sgci.users) THEN RAISE EXCEPTION 'Instalación de demostración inválida'; END IF;
END $$;
ALTER TABLE sgci.external_orders ADD CHECK(environment='test' AND account_id='1001' AND application_id='1002' AND
  ((channel='QR' AND resource_id='DEMO_CAJA') OR (channel='POINT' AND resource_id='DEMO_TERMINAL')));
ALTER TABLE sgci.fiscal_sources ADD COLUMN environment text NOT NULL DEFAULT 'DEMOSTRACION_SINTETICA'
  CHECK(environment='DEMOSTRACION_SINTETICA');
CREATE SCHEMA rehearsal;
CREATE TABLE rehearsal.orders (
  id text PRIMARY KEY, body text NOT NULL,
  reference uuid NOT NULL UNIQUE REFERENCES sgci.external_orders(external_reference),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved boolean NOT NULL DEFAULT false,
  provenance text NOT NULL DEFAULT 'DEMOSTRACION_SINTETICA' CHECK (provenance='DEMOSTRACION_SINTETICA')
);
GRANT USAGE ON SCHEMA rehearsal TO sgci_demo_runtime;
GRANT SELECT,INSERT(id,body,reference),UPDATE(approved) ON rehearsal.orders TO sgci_demo_runtime;
GRANT EXECUTE ON FUNCTION sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text),
  sgci.claim_external_dispatch(uuid,uuid),sgci.remember_external_identity(uuid,text),
  sgci.record_external_check(uuid,jsonb),sgci.consolidate_external_sale(uuid) TO sgci_demo_runtime;
GRANT SELECT,INSERT,UPDATE ON sgci.external_adapter_state,sgci.external_command_attempts,sgci.external_poll_schedule,
  sgci.external_poll_accounts,sgci.external_reconciliation TO sgci_demo_runtime;
