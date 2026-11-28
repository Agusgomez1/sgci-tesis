-- Preserve the existing exact ARS domain without an arbitrary 16-digit ceiling.
-- Provider-specific amount limits belong to the verified adapter, not silent rounding.
CREATE OR REPLACE FUNCTION sgci.record_external_check(target uuid, observation jsonb) RETURNS uuid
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
    observation->>'amount' !~ '^(0|[1-9][0-9]*)\.[0-9]{2}$' THEN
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
