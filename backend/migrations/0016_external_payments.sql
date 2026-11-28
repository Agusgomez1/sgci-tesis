-- New metadata is additive: historical cash and its approvals are not rewritten.
ALTER TABLE sgci.payments DROP CONSTRAINT payments_method_check;
ALTER TABLE sgci.payments ADD CONSTRAINT payments_method_check CHECK (method IN ('EFECTIVO','MERCADO_PAGO','POS')),
  ADD COLUMN provider text,
  ADD COLUMN channel text,
  ADD COLUMN instrument text,
  ADD CONSTRAINT payments_origin CHECK ((
    (method='EFECTIVO' AND provider IS NULL AND channel IS NULL AND instrument IS NULL) OR
    (method='MERCADO_PAGO' AND provider='MERCADO_PAGO' AND channel='QR' AND instrument IS NULL) OR
    (method='POS' AND provider='MERCADO_PAGO' AND channel='POINT' AND instrument IN ('DEBITO','CREDITO'))) IS TRUE);

CREATE TABLE sgci.external_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL UNIQUE REFERENCES sgci.payments(id),
  provider text NOT NULL CHECK (provider='MERCADO_PAGO'),
  channel text NOT NULL CHECK (channel IN ('QR','POINT')),
  account_id text NOT NULL CHECK (account_id ~ '^[0-9]{1,32}$'),
  application_id text NOT NULL CHECK (application_id ~ '^[0-9]{1,32}$'),
  environment text NOT NULL CHECK (environment IN ('test','production')),
  resource_id text NOT NULL CHECK (resource_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  external_reference uuid NOT NULL UNIQUE,
  idempotency_key uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  creation_body text NOT NULL CHECK (octet_length(creation_body)<=4096),
  external_id text CHECK (external_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(provider,account_id,environment,external_id)
);

CREATE FUNCTION sgci.protect_external_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (
      (to_jsonb(NEW)-'external_id') IS DISTINCT FROM (to_jsonb(OLD)-'external_id') OR
      (OLD.external_id IS NOT NULL AND NEW.external_id IS DISTINCT FROM OLD.external_id))) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Identidad externa conservada';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER external_order_history BEFORE UPDATE OR DELETE ON sgci.external_orders
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_external_order();

-- Backend-only preparation boundary. No HTTP route or provider is enabled by this function.
-- Bodies contain only fixed amounts, references and resource configuration, never card data.
CREATE FUNCTION sgci.start_external_payment(actor_id uuid, sale_id uuid, accepted_revision uuid,
  channel text, account_id text, application_id text, environment text, resource_id text, instrument text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales%ROWTYPE; payment sgci.payments%ROWTYPE; existing sgci.external_orders%ROWTYPE;
  amount text; body jsonb; result uuid;
BEGIN
  IF channel IS NULL OR channel NOT IN ('QR','POINT') OR account_id IS NULL OR account_id !~ '^[0-9]{1,32}$' OR
    application_id IS NULL OR application_id !~ '^[0-9]{1,32}$' OR environment IS NULL OR environment NOT IN ('test','production') OR
    resource_id IS NULL OR resource_id !~ '^[A-Za-z0-9_-]{1,128}$' OR
    (channel='QR' AND instrument IS NOT NULL) OR (channel='POINT' AND (instrument IS NULL OR instrument NOT IN ('DEBITO','CREDITO'))) THEN
    RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Configuración externa inválida';
  END IF;
  PERFORM id FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id AND responsible_id=actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  IF accepted_revision IS DISTINCT FROM sale.current_revision_id THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Revisión desactualizada';
  END IF;
  SELECT * INTO payment FROM sgci.payments p WHERE p.sale_id=sale.id;
  IF FOUND THEN
    SELECT * INTO existing FROM sgci.external_orders o WHERE o.payment_id=payment.id;
    IF existing.id IS NULL OR (existing.channel,existing.account_id,existing.application_id,existing.environment,existing.resource_id,payment.instrument)
      IS DISTINCT FROM (channel,account_id,application_id,environment,resource_id,instrument) THEN
      RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cobro único con otro medio o configuración';
    END IF;
    RETURN existing.id;
  END IF;
  IF sale.state<>'PENDIENTE' THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Venta cerrada'; END IF;
  PERFORM sgci.fix_sale_for_collection(actor_id,sale.id,accepted_revision);
  SELECT total::text INTO amount FROM sgci.sale_revisions WHERE id=accepted_revision;
  INSERT INTO sgci.payments(sale_id,revision_id,responsible_id,username,display_name,method,amount,currency,provider,channel,instrument)
    SELECT sale.id,accepted_revision,u.id,u.username,u.display_name,CASE WHEN channel='QR' THEN 'MERCADO_PAGO' ELSE 'POS' END,
      amount::numeric,'ARS','MERCADO_PAGO',channel,instrument FROM sgci.users u WHERE u.id=actor_id RETURNING * INTO payment;
  body := jsonb_build_object('type',lower(channel),'external_reference',sale.id,'total_amount',amount,
    'expiration_time','PT15M','transactions',jsonb_build_object('payments',jsonb_build_array(jsonb_build_object('amount',amount))),
    'config',CASE WHEN channel='QR' THEN jsonb_build_object('qr',jsonb_build_object('external_pos_id',resource_id,'mode','hybrid'))
      ELSE jsonb_build_object('point',jsonb_build_object('terminal_id',resource_id),
        'payment_method',jsonb_build_object('default_type',CASE WHEN instrument='DEBITO' THEN 'debit_card' ELSE 'credit_card' END)) END);
  INSERT INTO sgci.external_orders(payment_id,provider,channel,account_id,application_id,environment,resource_id,external_reference,creation_body)
    VALUES(payment.id,'MERCADO_PAGO',channel,account_id,application_id,environment,resource_id,sale.id,body::text) RETURNING id INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text) FROM PUBLIC;

-- Guard before successful cash replays, preserving existing grants.
CREATE OR REPLACE FUNCTION sgci.start_cash_payment(actor_id uuid, sale_id uuid, accepted_revision uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales%ROWTYPE;
BEGIN
  PERFORM id FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id AND responsible_id=actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Venta no disponible para cobro'; END IF;
  IF sale.state='CANCELADA' THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Venta cerrada',
      DETAIL=sgci.sale_validation('COLLECTION',sale.current_revision_id,jsonb_build_array(jsonb_build_object('reason','STATE_CHANGED')))::text;
  END IF;
  IF EXISTS (SELECT 1 FROM sgci.payments p WHERE p.sale_id=start_cash_payment.sale_id AND p.method<>'EFECTIVO') THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='El cobro externo no es efectivo';
  END IF;
  PERFORM sgci.fix_sale_for_collection(actor_id,sale_id,accepted_revision);
  IF EXISTS (SELECT 1 FROM sgci.payments p WHERE p.sale_id=start_cash_payment.sale_id) THEN RETURN; END IF;
  INSERT INTO sgci.payments(sale_id,revision_id,responsible_id,username,display_name,method,amount,currency)
    SELECT s.id,s.current_revision_id,u.id,u.username,u.display_name,'EFECTIVO',r.total,s.currency
    FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id JOIN sgci.users u ON u.id=s.responsible_id
    WHERE s.id=start_cash_payment.sale_id;
END;
$$;

CREATE OR REPLACE FUNCTION sgci.receive_cash_payment(actor_id uuid, sale_id uuid, payment_id uuid, received boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE payment sgci.payments%ROWTYPE;
BEGIN
  IF received IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Declaración explícita requerida'; END IF;
  PERFORM id FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  PERFORM id FROM sgci.sales WHERE id=sale_id AND responsible_id=actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  SELECT * INTO payment FROM sgci.payments p WHERE p.sale_id=receive_cash_payment.sale_id AND p.id=payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Cobro no disponible'; END IF;
  IF payment.method<>'EFECTIVO' THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='El cobro externo no es efectivo'; END IF;
  IF payment.state='APROBADO' THEN RETURN; END IF;
  UPDATE sgci.payments SET state='APROBADO',received_at=clock_timestamp() WHERE id=payment.id;
END;
$$;

