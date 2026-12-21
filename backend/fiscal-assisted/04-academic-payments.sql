-- Optional extension v1. The installer verifies the existing academic fingerprint and holds a transaction.
CREATE SCHEMA rehearsal;
REVOKE ALL ON SCHEMA rehearsal FROM PUBLIC;
CREATE TABLE rehearsal.profile (
  version integer PRIMARY KEY CHECK (version=1), accepting boolean NOT NULL
);
INSERT INTO rehearsal.profile VALUES (1,true);
CREATE TABLE rehearsal.daily (
  business_day date PRIMARY KEY, used integer NOT NULL CHECK (used BETWEEN 1 AND 100)
);
CREATE TABLE rehearsal.orders (
  id text PRIMARY KEY, reference uuid NOT NULL UNIQUE REFERENCES sgci.external_orders(external_reference),
  body text NOT NULL, created_at timestamptz NOT NULL, approved boolean NOT NULL DEFAULT false,
  provenance text NOT NULL DEFAULT 'ACADEMICA_SINTETICA' CHECK (provenance='ACADEMICA_SINTETICA')
);

-- The original routine locks the sale and returns its existing order before any new INSERT.
-- Quota, provider identity, exclusive occupancy and payment commit or roll back together.
ALTER TABLE sgci.external_orders ADD COLUMN academic_origin text NOT NULL DEFAULT 'ACADEMICA_SINTETICA',
  ADD CONSTRAINT academic_resource CHECK (academic_origin='ACADEMICA_SINTETICA'
    AND environment='test' AND account_id='1001' AND application_id='1002'
    AND ((channel='QR' AND resource_id='DEMO_CAJA') OR (channel='POINT' AND resource_id='DEMO_TERMINAL'))
    AND (external_id IS NULL OR external_id='ORD'||idempotency_key::text));
CREATE FUNCTION rehearsal.reserve() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE p sgci.payments%ROWTYPE; request jsonb:=NEW.creation_body::jsonb;
BEGIN
  PERFORM 1 FROM rehearsal.profile WHERE accepting FOR SHARE;
  IF NOT FOUND OR current_setting('sgci.restore_quarantine',true)='on' THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Nuevos inicios suspendidos';
  END IF;
  SELECT * INTO STRICT p FROM sgci.payments WHERE id=NEW.payment_id;
  IF (p.channel=NEW.channel AND p.sale_id=NEW.external_reference AND p.currency='ARS'
      AND p.amount>0 AND p.amount<=500000 AND request->>'expiration_time'='PT15M'
      AND (request#>>'{transactions,payments,0,amount}')::numeric=p.amount
      AND request->>'external_reference'=p.sale_id::text
      AND (NEW.channel='QR' OR request#>>'{config,payment_method,default_type}'=
        CASE WHEN p.instrument='DEBITO' THEN 'debit_card' ELSE 'credit_card' END)) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Orden de ensayo inválida';
  END IF;
  INSERT INTO rehearsal.daily AS d VALUES ((NEW.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,1)
    ON CONFLICT(business_day) DO UPDATE SET used=d.used+1 WHERE d.used<100;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cupo diario agotado'; END IF;
  INSERT INTO rehearsal.orders(id,reference,body,created_at)
    VALUES ('ORD'||NEW.idempotency_key::text,NEW.external_reference,NEW.creation_body,NEW.created_at);
  RETURN NEW;
END $$;
CREATE TRIGGER academic_reservation AFTER INSERT ON sgci.external_orders
  FOR EACH ROW EXECUTE FUNCTION rehearsal.reserve();

ALTER TABLE sgci.payments ADD CONSTRAINT academic_payment CHECK
  (method='EFECTIVO' OR (method IN ('MERCADO_PAGO','POS') AND currency='ARS' AND amount>0 AND amount<=500000));
CREATE FUNCTION rehearsal.bound_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM sgci.external_orders o JOIN rehearsal.orders r ON r.reference=o.external_reference
      WHERE o.payment_id=NEW.id AND o.channel=NEW.channel AND o.external_reference=NEW.sale_id) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Falta procedencia académica';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER academic_binding AFTER INSERT OR UPDATE ON sgci.payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.method<>'EFECTIVO') EXECUTE FUNCTION rehearsal.bound_payment();

CREATE FUNCTION rehearsal.check_result() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM rehearsal.orders r JOIN sgci.external_orders o ON o.external_reference=r.reference
    WHERE o.id=NEW.order_id AND r.id=NEW.external_id AND
    ((NEW.outcome='APPROVED' AND r.approved) OR (NEW.outcome='EXPIRED' AND NOT r.approved
       AND clock_timestamp()>=r.created_at+interval '15 minutes') OR (NEW.outcome='PENDING' AND NOT NEW.resource_available)) FOR SHARE OF r) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Resultado no respaldado por el simulador';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER academic_result BEFORE INSERT ON sgci.external_checks FOR EACH ROW EXECUTE FUNCTION rehearsal.check_result();

CREATE FUNCTION rehearsal.approve() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF OLD.approved OR NOT NEW.approved OR clock_timestamp()>=OLD.created_at+interval '15 minutes'
    OR current_setting('sgci.restore_quarantine',true)='on'
    OR NOT EXISTS (SELECT FROM sgci.external_orders o JOIN sgci.external_occupancy x ON x.order_id=o.id
      JOIN sgci.payments p ON p.id=o.payment_id WHERE o.external_id=OLD.id AND o.external_reference=OLD.reference
      AND p.state='PENDIENTE') THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='No se admite la aprobación'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER academic_approval BEFORE UPDATE OF approved ON rehearsal.orders FOR EACH ROW EXECUTE FUNCTION rehearsal.approve();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rehearsal FROM PUBLIC;
GRANT USAGE ON SCHEMA rehearsal TO sgci_app;
GRANT SELECT ON rehearsal.profile,rehearsal.daily,rehearsal.orders TO sgci_app;
GRANT UPDATE(approved) ON rehearsal.orders TO sgci_app;
GRANT EXECUTE ON FUNCTION sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text),
  sgci.claim_external_dispatch(uuid,uuid),sgci.remember_external_identity(uuid,text),
  sgci.record_external_check(uuid,jsonb),sgci.consolidate_external_sale(uuid) TO sgci_app;
GRANT SELECT,INSERT,UPDATE ON sgci.external_adapter_state,sgci.external_command_attempts,sgci.external_poll_schedule,
  sgci.external_poll_accounts,sgci.external_reconciliation TO sgci_app;
ALTER TABLE sgci.payments DROP CONSTRAINT academic_cash_only;
