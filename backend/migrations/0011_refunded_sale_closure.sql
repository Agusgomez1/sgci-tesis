-- A separate administrative closure: the approved payment and refund remain history.
ALTER TABLE sgci.sales ADD COLUMN resolution_refund_id uuid REFERENCES sgci.refunds(id);
DO $$
DECLARE previous_check text;
BEGIN
  SELECT conname INTO STRICT previous_check FROM pg_constraint
    WHERE conrelid='sgci.sales'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%resolution_kind%'
      AND pg_get_constraintdef(oid) LIKE '%CANCELACION%'
      AND pg_get_constraintdef(oid) LIKE '%cash_not_received%';
  EXECUTE format('ALTER TABLE sgci.sales DROP CONSTRAINT %I', previous_check);
END;
$$;
ALTER TABLE sgci.sales
  ADD CONSTRAINT sales_cancel_evidence CHECK (resolution_kind IS DISTINCT FROM 'CANCELACION' OR
    (state='CANCELADA' AND ((cash_not_received AND resolution_refund_id IS NULL) OR
      (NOT cash_not_received AND resolution_refund_id IS NOT NULL)))),
  ADD CONSTRAINT sales_refund_resolution CHECK (resolution_refund_id IS NULL OR
    (resolution_kind IS NOT DISTINCT FROM 'CANCELACION' AND cash_not_received IS NOT DISTINCT FROM false));

CREATE OR REPLACE FUNCTION sgci.protect_sale_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE refunded_closure boolean;
BEGIN
  refunded_closure := NEW.state='CANCELADA' AND NEW.resolution_kind='CANCELACION' AND
    NEW.resolution_refund_id IS NOT NULL AND NEW.cash_not_received=false AND
    EXISTS (SELECT 1 FROM sgci.users WHERE id=NEW.resolved_by AND active AND role='ADMINISTRADOR') AND
    EXISTS (SELECT 1 FROM sgci.refunds r JOIN sgci.payments p ON p.id=r.payment_id
      WHERE r.id=NEW.resolution_refund_id AND r.sale_id=OLD.id AND p.sale_id=OLD.id
        AND p.state='APROBADO' AND r.returned AND r.amount=p.amount AND r.currency=p.currency AND r.method=p.method);
  IF (OLD.state IN ('CONFIRMADA','CANCELADA') AND NEW IS DISTINCT FROM OLD) OR
      (NEW.resolution_refund_id IS NOT NULL AND NOT refunded_closure) OR
      (OLD.consolidation_blocker IS NOT NULL AND
        (NEW.state,NEW.consolidation_blocker,NEW.blocked_at) IS DISTINCT FROM
        (OLD.state,OLD.consolidation_blocker,OLD.blocked_at) AND NOT
        (refunded_closure OR (NEW.state='CONFIRMADA' AND NEW.resolution_kind='CONFIRMACION' AND NEW.resolved_by IS NOT NULL AND
         EXISTS (SELECT 1 FROM sgci.users WHERE id=NEW.resolved_by AND active AND role='ADMINISTRADOR')))) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Resultado histórico conservado';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION sgci.cancel_refunded_sale(actor_id uuid, sale_id uuid, revision_id uuid, payment_id uuid, refund_id uuid, confirmed boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor sgci.users%ROWTYPE; sale sgci.sales%ROWTYPE; payment sgci.payments%ROWTYPE; refund sgci.refunds%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active AND role='ADMINISTRADOR' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  IF confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Confirmación requerida'; END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  SELECT * INTO payment FROM sgci.payments p WHERE p.sale_id=sale.id FOR UPDATE;
  SELECT * INTO refund FROM sgci.refunds r WHERE r.sale_id=sale.id;
  IF revision_id IS DISTINCT FROM sale.current_revision_id OR payment_id IS NULL OR refund_id IS NULL OR
      payment_id IS DISTINCT FROM payment.id OR refund_id IS DISTINCT FROM refund.id THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Consultar venta, cobro y devolución vigentes';
  END IF;
  IF sale.state='CANCELADA' AND sale.resolution_refund_id=refund.id THEN RETURN; END IF;
  IF sale.state<>'PENDIENTE' OR payment.state<>'APROBADO' OR NOT refund.returned OR
      (refund.payment_id,refund.amount,refund.currency,refund.method) IS DISTINCT FROM
      (payment.id,payment.amount,payment.currency,payment.method) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Venta no disponible para cierre por devolución';
  END IF;
  UPDATE sgci.sales SET state='CANCELADA',resolution_kind='CANCELACION',resolution_refund_id=refund.id,
    resolved_by=actor.id,resolved_username=actor.username,resolved_display_name=actor.display_name,
    resolved_at=clock_timestamp(),cash_not_received=false,resolved_blocker=sale.consolidation_blocker,
    resolved_blocked_at=sale.blocked_at,consolidation_blocker=NULL,blocked_at=NULL WHERE id=sale.id;
END;
$$;
REVOKE ALL ON FUNCTION sgci.cancel_refunded_sale(uuid,uuid,uuid,uuid,uuid,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sgci.cancel_sale(actor_id uuid, sale_id uuid, revision_id uuid, payment_id uuid, no_cash_received boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor sgci.users%ROWTYPE; originator sgci.users%ROWTYPE; sale sgci.sales%ROWTYPE; payment sgci.payments%ROWTYPE;
BEGIN
  IF no_cash_received IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Declaración requerida'; END IF;
  -- Lock account activity before the sale, as in collection and user maintenance.
  PERFORM u.id FROM sgci.users u WHERE u.id=actor_id OR u.id=(SELECT s.responsible_id FROM sgci.sales s WHERE s.id=sale_id)
    ORDER BY u.id FOR SHARE;
  SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  SELECT * INTO originator FROM sgci.users WHERE id=sale.responsible_id;
  IF sale.responsible_id<>actor_id AND NOT (actor.role='ADMINISTRADOR' AND originator.role='CAJERO' AND NOT originator.active) THEN
    RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado';
  END IF;
  SELECT * INTO payment FROM sgci.payments p WHERE p.sale_id=sale.id FOR UPDATE;
  IF revision_id IS DISTINCT FROM sale.current_revision_id OR payment_id IS DISTINCT FROM payment.id THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Consultar la operación vigente';
  END IF;
  IF sale.resolution_refund_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cierre por devolución conservado'; END IF;
  IF sale.state='CANCELADA' THEN RETURN; END IF;
  IF sale.state<>'PENDIENTE' OR sale.consolidation_blocker IS NOT NULL OR
      (payment.id IS NOT NULL AND NOT (payment.state IN ('RECHAZADO','CANCELADO') OR
        (payment.method='EFECTIVO' AND payment.state='PENDIENTE' AND payment.received_at IS NULL))) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cobro sin resolver';
  END IF;
  IF payment.state='PENDIENTE' THEN UPDATE sgci.payments SET state='CANCELADO' WHERE id=payment.id; END IF;
  UPDATE sgci.sales SET state='CANCELADA',resolution_kind='CANCELACION',resolved_by=actor.id,
    resolved_username=actor.username,resolved_display_name=actor.display_name,resolved_at=clock_timestamp(),cash_not_received=true WHERE id=sale.id;
END;
$$;
