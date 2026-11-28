-- Additive local adapter state. No runtime grants; historical orders/requests are immutable.
CREATE TABLE sgci.external_adapter_state (
 order_id uuid PRIMARY KEY REFERENCES sgci.external_orders(id),
 remote_payment_id text CHECK(remote_payment_id ~ '^[A-Za-z0-9_-]{1,128}$'),
 remote_created_at timestamptz,
 cancel_key uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 lease_token uuid, lease_until timestamptz,
 last_verified_at timestamptz, last_outcome text,
 CHECK ((lease_token IS NULL)=(lease_until IS NULL))
);
CREATE TABLE sgci.external_command_attempts (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES sgci.external_orders(id),
 kind text NOT NULL CHECK(kind IN ('CREATE','REPLAY','QUERY','CANCEL')),
 started_at timestamptz NOT NULL, finished_at timestamptz,
 result text CHECK(result IN ('VERIFIED','ACCEPTED','UNCERTAIN','RATE_LIMITED','INVALID')),
 CHECK ((finished_at IS NULL)=(result IS NULL))
);
CREATE UNIQUE INDEX external_one_create ON sgci.external_command_attempts(order_id) WHERE kind='CREATE';
CREATE UNIQUE INDEX external_one_replay ON sgci.external_command_attempts(order_id) WHERE kind='REPLAY';
CREATE UNIQUE INDEX external_one_cancel ON sgci.external_command_attempts(order_id) WHERE kind='CANCEL';
REVOKE ALL ON sgci.external_adapter_state,sgci.external_command_attempts FROM PUBLIC;

-- Only future intents use the verified minimal Point representation. Never rewrite old requests.
CREATE OR REPLACE FUNCTION sgci.start_external_payment(actor_id uuid, sale_id uuid, accepted_revision uuid,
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
  SELECT trunc(total)::text || '.' || lpad(((total-trunc(total))*100)::integer::text,2,'0') INTO amount FROM sgci.sale_revisions WHERE id=accepted_revision;
  INSERT INTO sgci.payments(sale_id,revision_id,responsible_id,username,display_name,method,amount,currency,provider,channel,instrument)
    SELECT sale.id,accepted_revision,u.id,u.username,u.display_name,CASE WHEN channel='QR' THEN 'MERCADO_PAGO' ELSE 'POS' END,
      amount::numeric,'ARS','MERCADO_PAGO',channel,instrument FROM sgci.users u WHERE u.id=actor_id RETURNING * INTO payment;
  body := jsonb_build_object('type',lower(channel),'external_reference',sale.id,
    'expiration_time','PT15M','transactions',jsonb_build_object('payments',jsonb_build_array(jsonb_build_object('amount',amount))),
    'config',CASE WHEN channel='QR' THEN jsonb_build_object('qr',jsonb_build_object('external_pos_id',resource_id,'mode','hybrid'))
      ELSE jsonb_build_object('point',jsonb_build_object('terminal_id',resource_id,'print_on_terminal','no_ticket'),
        'payment_method',jsonb_build_object('default_type',CASE WHEN instrument='DEBITO' THEN 'debit_card' ELSE 'credit_card' END)) END);
  IF channel='QR' THEN body := body || jsonb_build_object('total_amount',amount); END IF;
  INSERT INTO sgci.external_orders(payment_id,provider,channel,account_id,application_id,environment,resource_id,external_reference,creation_body)
    VALUES(payment.id,'MERCADO_PAGO',channel,account_id,application_id,environment,resource_id,sale.id,body::text) RETURNING id INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text) FROM PUBLIC;
