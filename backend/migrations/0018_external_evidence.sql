ALTER TABLE sgci.external_dispatch ADD COLUMN last_outcome text
  CHECK (last_outcome IN ('PENDING','APPROVED','REJECTED','CANCELLED','EXPIRED','REVIEW','CANCEL_REQUESTED'));
CREATE TABLE sgci.external_incidents (
  order_id uuid PRIMARY KEY REFERENCES sgci.external_orders(id),
  check_id uuid NOT NULL REFERENCES sgci.external_checks(id),
  reason text NOT NULL CHECK (reason='LATE_APPROVAL'),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER external_incident_history BEFORE UPDATE OR DELETE ON sgci.external_incidents
  FOR EACH ROW EXECUTE FUNCTION sgci.keep_external_check();

CREATE FUNCTION sgci.remember_external_identity(target uuid, identity text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF identity IS NULL OR identity !~ '^[A-Za-z0-9_-]{1,128}$' OR NOT EXISTS(
    SELECT 1 FROM sgci.external_dispatch WHERE order_id=target AND attempted_at IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Identidad externa inválida';
  END IF;
  UPDATE sgci.external_orders SET external_id=identity WHERE id=target;
END;
$$;
REVOKE ALL ON FUNCTION sgci.remember_external_identity(uuid,text) FROM PUBLIC;

-- Internal adapter boundary: never accept this object from a browser or raw Webhook.
-- The adapter must first perform an authenticated GET; the core independently correlates every field.
CREATE FUNCTION sgci.record_external_check(target uuid, observation jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE operation sgci.external_orders%ROWTYPE; payment sgci.payments%ROWTYPE; sale sgci.sales%ROWTYPE;
  outcome text; identity text; available boolean; proof text; receipt uuid; field text;
BEGIN
  SELECT * INTO operation FROM sgci.external_orders WHERE id=target;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Operación no disponible'; END IF;
  SELECT s.* INTO sale FROM sgci.sales s JOIN sgci.payments p ON p.sale_id=s.id WHERE p.id=operation.payment_id FOR UPDATE OF s;
  SELECT * INTO payment FROM sgci.payments WHERE id=operation.payment_id FOR UPDATE;
  -- Serialize identity assignment with other responses, then reread the immutable correlation.
  SELECT * INTO operation FROM sgci.external_orders WHERE id=target FOR UPDATE;
  IF jsonb_typeof(observation) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Evidencia incompatible';
  END IF;
  FOREACH field IN ARRAY ARRAY['authentication','provider','channel','accountId','applicationId','environment','resourceId','externalId','reference','amount','currency','outcome'] LOOP
    IF jsonb_typeof(observation->field) IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Evidencia incompleta';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM jsonb_object_keys(observation))<>14 OR NOT observation ? 'instrument' OR
    jsonb_typeof(observation->'resourceAvailable') IS DISTINCT FROM 'boolean' OR
    observation->>'authentication'<>'AUTHENTICATED_QUERY' OR
    (observation->>'provider',observation->>'channel',observation->>'accountId',observation->>'applicationId',
     observation->>'environment',observation->>'resourceId',observation->>'reference',observation->>'currency',observation->>'instrument')
    IS DISTINCT FROM (operation.provider,operation.channel,operation.account_id,operation.application_id,
      operation.environment,operation.resource_id,operation.external_reference::text,payment.currency,payment.instrument) OR
    observation->>'amount' !~ '^(0|[1-9][0-9]{0,15})\.[0-9]{2}$' THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Correlación externa incompatible';
  END IF;
  IF (observation->>'amount')::numeric IS DISTINCT FROM payment.amount THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Importe externo incompatible';
  END IF;
  identity := observation->>'externalId'; outcome := observation->>'outcome';
  available := (observation->>'resourceAvailable')::boolean;
  IF identity !~ '^[A-Za-z0-9_-]{1,128}$' OR (operation.external_id IS NOT NULL AND operation.external_id<>identity) OR
    outcome NOT IN ('PENDING','APPROVED','REJECTED','CANCELLED','EXPIRED','REVIEW','CANCEL_REQUESTED') OR
    (available AND outcome NOT IN ('APPROVED','REJECTED','CANCELLED','EXPIRED')) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Resultado externo incompatible';
  END IF;
  UPDATE sgci.external_orders SET external_id=identity WHERE id=target;
  proof := encode(sha256(convert_to(observation::text,'UTF8')),'hex');
  INSERT INTO sgci.external_checks(order_id,external_id,fingerprint,outcome,resource_available)
    VALUES(target,identity,proof,outcome,available) ON CONFLICT(order_id,fingerprint) DO NOTHING RETURNING id INTO receipt;
  IF receipt IS NULL THEN SELECT id INTO receipt FROM sgci.external_checks WHERE order_id=target AND fingerprint=proof; END IF;
  UPDATE sgci.external_dispatch SET last_checked_at=clock_timestamp(),last_outcome=CASE
    WHEN payment.state='APROBADO' THEN 'APPROVED'
    WHEN payment.state IN ('RECHAZADO','CANCELADO') THEN COALESCE(last_outcome,CASE WHEN payment.state='RECHAZADO' THEN 'REJECTED' ELSE 'CANCELLED' END)
    ELSE outcome END WHERE order_id=target;
  IF outcome='APPROVED' THEN
    IF payment.state IN ('RECHAZADO','CANCELADO') OR sale.state='CANCELADA' THEN
      INSERT INTO sgci.external_incidents(order_id,check_id,reason) VALUES(target,receipt,'LATE_APPROVAL') ON CONFLICT DO NOTHING;
    ELSIF payment.state='PENDIENTE' AND sale.state='PENDIENTE' THEN
      UPDATE sgci.payments SET state='APROBADO',received_at=clock_timestamp() WHERE id=payment.id;
    END IF;
  ELSIF outcome IN ('REJECTED','CANCELLED','EXPIRED') AND payment.state='PENDIENTE' AND sale.state='PENDIENTE' THEN
    UPDATE sgci.payments SET state=CASE WHEN outcome='REJECTED' THEN 'RECHAZADO' ELSE 'CANCELADO' END WHERE id=payment.id;
  END IF;
  IF available THEN PERFORM sgci.release_external_resource(target,receipt); END IF;
  RETURN receipt;
END;
$$;
REVOKE ALL ON FUNCTION sgci.record_external_check(uuid,jsonb) FROM PUBLIC;

CREATE FUNCTION sgci.consolidate_external_sale(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales%ROWTYPE;
BEGIN
  SELECT s.* INTO sale FROM sgci.sales s JOIN sgci.payments p ON p.sale_id=s.id JOIN sgci.external_orders o ON o.payment_id=p.id
    WHERE o.id=target AND p.state='APROBADO' FOR UPDATE OF s;
  IF NOT FOUND OR sale.state='CANCELADA' THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM sgci.external_incidents WHERE order_id=target) OR NOT EXISTS(
    SELECT 1 FROM sgci.external_checks WHERE order_id=target AND outcome='APPROVED') THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Aprobación externa no acreditada';
  END IF;
  -- Reuse the existing atomic stock/consolidation implementation and its administrative exception.
  PERFORM sgci.complete_cash_sale(sale.responsible_id,sale.id,false);
END;
$$;
REVOKE ALL ON FUNCTION sgci.consolidate_external_sale(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sgci.consolidate_cash_sale(actor_id uuid, sale_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM sgci.payments p WHERE p.sale_id=consolidate_cash_sale.sale_id AND p.method<>'EFECTIVO') THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='El cobro externo no es efectivo';
  END IF;
  PERFORM sgci.complete_cash_sale(actor_id,sale_id,false);
END;
$$;
CREATE OR REPLACE FUNCTION sgci.resolve_cash_sale(actor_id uuid, sale_id uuid, payment_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF payment_id IS NULL OR NOT EXISTS(SELECT 1 FROM sgci.payments p WHERE p.id=payment_id AND p.sale_id=resolve_cash_sale.sale_id) THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Consultar el cobro vigente';
  END IF;
  IF EXISTS(SELECT 1 FROM sgci.payments p WHERE p.id=payment_id AND p.method<>'EFECTIVO') AND NOT EXISTS(
    SELECT 1 FROM sgci.external_orders o JOIN sgci.external_checks c ON c.order_id=o.id
      WHERE o.payment_id=resolve_cash_sale.payment_id AND c.outcome='APPROVED'
        AND NOT EXISTS(SELECT 1 FROM sgci.external_incidents WHERE order_id=o.id)) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Aprobación externa no acreditada';
  END IF;
  PERFORM sgci.complete_cash_sale(actor_id,sale_id,true);
END;
$$;
CREATE FUNCTION sgci.protect_external_incident_sale() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state<>OLD.state AND EXISTS(SELECT 1 FROM sgci.external_incidents i JOIN sgci.external_orders o ON o.id=i.order_id
    JOIN sgci.payments p ON p.id=o.payment_id WHERE p.sale_id=OLD.id) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Incidencia externa requiere revisión administrativa';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER external_incident_sale BEFORE UPDATE ON sgci.sales
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_external_incident_sale();

-- Verified results also prohibit a first dispatch from an outdated worker.
CREATE OR REPLACE FUNCTION sgci.claim_external_dispatch(actor_id uuid, target uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales%ROWTYPE; operation sgci.external_orders%ROWTYPE; attempt uuid;
BEGIN
  PERFORM id FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  SELECT * INTO operation FROM sgci.external_orders WHERE id=target;
  SELECT s.* INTO sale FROM sgci.sales s JOIN sgci.payments p ON p.sale_id=s.id
    WHERE p.id=operation.payment_id AND s.responsible_id=actor_id FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Operación no disponible'; END IF;
  IF sale.state<>'PENDIENTE' OR operation.external_id IS NOT NULL OR
    NOT EXISTS(SELECT 1 FROM sgci.payments WHERE id=operation.payment_id AND state='PENDIENTE') OR
    EXISTS(SELECT 1 FROM sgci.external_checks WHERE order_id=target) OR NOT EXISTS(SELECT 1 FROM sgci.external_occupancy WHERE order_id=target) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Operación no disponible';
  END IF;
  -- Persist uncertainty BEFORE calling the provider, once only. A crash here requires reconciliation.
  UPDATE sgci.external_dispatch SET attempted_at=clock_timestamp(),attempt_id=gen_random_uuid()
    WHERE order_id=target AND attempted_at IS NULL RETURNING attempt_id INTO attempt;
  RETURN attempt;
END;
$$;
