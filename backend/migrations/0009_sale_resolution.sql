ALTER TABLE sgci.sales DROP CONSTRAINT sales_state_check;
ALTER TABLE sgci.sales
  ADD CONSTRAINT sales_state_check CHECK (state IN ('PENDIENTE','CONFIRMADA','CANCELADA')),
  ADD COLUMN resolution_kind text CHECK (resolution_kind IN ('CANCELACION','CONFIRMACION')),
  ADD COLUMN resolved_by uuid REFERENCES sgci.users(id),
  ADD COLUMN resolved_username text,
  ADD COLUMN resolved_display_name text,
  ADD COLUMN resolved_at timestamptz(3),
  ADD COLUMN resolved_blocker text,
  ADD COLUMN resolved_blocked_at timestamptz(3),
  ADD COLUMN cash_not_received boolean,
  ADD CHECK ((resolution_kind IS NULL AND resolved_by IS NULL AND resolved_at IS NULL AND resolved_username IS NULL AND resolved_display_name IS NULL AND cash_not_received IS NULL)
    OR (resolution_kind IS NOT NULL AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolved_username IS NOT NULL AND resolved_display_name IS NOT NULL AND cash_not_received IS NOT NULL)),
  ADD CHECK (resolution_kind IS DISTINCT FROM 'CANCELACION' OR (state='CANCELADA' AND cash_not_received)),
  ADD CHECK (resolution_kind IS DISTINCT FROM 'CONFIRMACION' OR (state='CONFIRMADA' AND NOT cash_not_received)),
  ADD CHECK ((state='CANCELADA') = (resolution_kind IS NOT DISTINCT FROM 'CANCELACION')),
  ADD CHECK ((resolved_blocker IS NULL) = (resolved_blocked_at IS NULL));
ALTER TABLE sgci.payments DROP CONSTRAINT payments_state_check;
ALTER TABLE sgci.payments ADD CONSTRAINT payments_state_check CHECK (state IN ('PENDIENTE','APROBADO','RECHAZADO','CANCELADO'));

CREATE OR REPLACE FUNCTION sgci.protect_payment_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cobro conservado'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'PENDIENTE' OR NOT EXISTS (SELECT 1 FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id
        WHERE s.id=NEW.sale_id AND s.state='PENDIENTE' AND s.fixed_at IS NOT NULL AND r.id=NEW.revision_id
          AND s.responsible_id=NEW.responsible_id AND s.currency=NEW.currency AND r.total=NEW.amount) THEN
      RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cobro incompatible';
    END IF;
  ELSIF OLD.state<>'PENDIENTE' OR NEW.state NOT IN ('APROBADO','RECHAZADO','CANCELADO') OR
      (to_jsonb(NEW)-'state'-'received_at') IS DISTINCT FROM (to_jsonb(OLD)-'state'-'received_at') THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cobro histórico inmutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION sgci.protect_sale_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.state IN ('CONFIRMADA','CANCELADA') AND NEW IS DISTINCT FROM OLD) OR
      (OLD.consolidation_blocker IS NOT NULL AND
        (NEW.state,NEW.consolidation_blocker,NEW.blocked_at) IS DISTINCT FROM
        (OLD.state,OLD.consolidation_blocker,OLD.blocked_at) AND NOT
        (NEW.state='CONFIRMADA' AND NEW.resolution_kind='CONFIRMACION' AND NEW.resolved_by IS NOT NULL AND
         EXISTS (SELECT 1 FROM sgci.users WHERE id=NEW.resolved_by AND active AND role='ADMINISTRADOR'))) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Resultado histórico conservado';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION sgci.cancel_sale(actor_id uuid, sale_id uuid, revision_id uuid, payment_id uuid, no_cash_received boolean) RETURNS void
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

CREATE OR REPLACE FUNCTION sgci.start_cash_payment(actor_id uuid, sale_id uuid, accepted_revision uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM id FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  PERFORM id FROM sgci.sales WHERE id=sale_id AND responsible_id=actor_id AND state<>'CANCELADA' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Venta no disponible para cobro'; END IF;
  PERFORM sgci.fix_sale_for_collection(actor_id,sale_id,accepted_revision);
  IF EXISTS (SELECT 1 FROM sgci.payments p WHERE p.sale_id=start_cash_payment.sale_id) THEN RETURN; END IF;
  INSERT INTO sgci.payments(sale_id,revision_id,responsible_id,username,display_name,method,amount,currency)
    SELECT s.id,s.current_revision_id,u.id,u.username,u.display_name,'EFECTIVO',r.total,s.currency
    FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id JOIN sgci.users u ON u.id=s.responsible_id
    WHERE s.id=start_cash_payment.sale_id;
END;
$$;

-- Private shared implementation: only the normal wrapper and explicit administrative action call it.
CREATE FUNCTION sgci.complete_cash_sale(actor_id uuid, sale_id uuid, administrative boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  actor sgci.users%ROWTYPE; sale sgci.sales%ROWTYPE; payment sgci.payments%ROWTYPE;
  line record; new_version bigint; confirmed timestamptz(3); blocker text;
BEGIN
  IF administrative THEN
    SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active AND role='ADMINISTRADOR' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id AND (administrative OR responsible_id=actor_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  SELECT * INTO payment FROM sgci.payments p WHERE p.sale_id=complete_cash_sale.sale_id FOR UPDATE;
  IF NOT FOUND OR payment.state<>'APROBADO' THEN RAISE EXCEPTION USING ERRCODE='P2101', MESSAGE='Recepción no declarada'; END IF;
  IF sale.state='CONFIRMADA' THEN RETURN; END IF;
  IF sale.state<>'PENDIENTE' THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Venta cerrada'; END IF;
  IF sale.consolidation_blocker IS NOT NULL AND NOT administrative THEN RETURN; END IF;
  BEGIN
    PERFORM p.id FROM sgci.products p JOIN sgci.sale_lines l ON l.product_id=p.id
      WHERE l.revision_id=sale.current_revision_id ORDER BY p.id FOR UPDATE OF p;
    IF payment.revision_id<>sale.current_revision_id OR payment.currency<>sale.currency OR
        payment.amount IS DISTINCT FROM (SELECT sum(subtotal) FROM sgci.sale_lines WHERE revision_id=sale.current_revision_id) THEN
      blocker := 'CONSOLIDATION_FAILED';
    ELSIF EXISTS (SELECT 1 FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
        WHERE l.revision_id=sale.current_revision_id AND NOT p.active) THEN blocker := 'PRODUCT_INACTIVE';
    ELSIF EXISTS (SELECT 1 FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
        WHERE l.revision_id=sale.current_revision_id AND p.stock<l.quantity) THEN blocker := 'INSUFFICIENT_STOCK';
    ELSE
      confirmed := clock_timestamp();
      FOR line IN SELECT l.*,p.stock FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
          WHERE l.revision_id=sale.current_revision_id ORDER BY p.id LOOP
        UPDATE sgci.products SET stock=stock-line.quantity WHERE id=line.product_id RETURNING stock_version INTO new_version;
        INSERT INTO sgci.stock_movements(id,product_id,responsible_id,type,product_code,product_name,username,display_name,
          difference,previous_stock,stock,stock_version,reason,occurred_at,sale_id)
        VALUES(gen_random_uuid(),line.product_id,CASE WHEN administrative THEN actor.id ELSE sale.responsible_id END,
          'VENTA',line.product_code,line.product_name,CASE WHEN administrative THEN actor.username ELSE sale.username END,
          CASE WHEN administrative THEN actor.display_name ELSE sale.display_name END,
          -line.quantity,line.stock,line.stock-line.quantity,new_version,'Confirmación de venta',confirmed,sale.id);
      END LOOP;
      UPDATE sgci.sales SET state='CONFIRMADA',confirmed_at=confirmed,fiscal_obligation='PENDIENTE',consolidation_blocker=NULL,blocked_at=NULL,
        resolution_kind=CASE WHEN administrative THEN 'CONFIRMACION' END,resolved_by=actor.id,resolved_username=actor.username,
        resolved_display_name=actor.display_name,resolved_at=CASE WHEN administrative THEN confirmed END,
        resolved_blocker=CASE WHEN administrative THEN sale.consolidation_blocker END,
        resolved_blocked_at=CASE WHEN administrative THEN sale.blocked_at END,
        cash_not_received=CASE WHEN administrative THEN false END WHERE id=sale.id;
    END IF;
  EXCEPTION WHEN OTHERS THEN blocker := 'CONSOLIDATION_FAILED';
  END;
  IF blocker IS NOT NULL THEN
    IF administrative THEN RAISE EXCEPTION USING ERRCODE='P2006', MESSAGE='La operación continúa pendiente'; END IF;
    UPDATE sgci.sales SET consolidation_blocker=blocker,blocked_at=clock_timestamp() WHERE id=sale.id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION sgci.consolidate_cash_sale(actor_id uuid, sale_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN PERFORM sgci.complete_cash_sale(actor_id,sale_id,false); END;
$$;
CREATE FUNCTION sgci.resolve_cash_sale(actor_id uuid, sale_id uuid, payment_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF payment_id IS NULL OR NOT EXISTS (SELECT 1 FROM sgci.payments p WHERE p.id=payment_id AND p.sale_id=resolve_cash_sale.sale_id) THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Consultar el cobro vigente';
  END IF;
  PERFORM sgci.complete_cash_sale(actor_id,sale_id,true);
END;
$$;
REVOKE ALL ON FUNCTION sgci.cancel_sale(uuid,uuid,uuid,uuid,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION sgci.complete_cash_sale(uuid,uuid,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION sgci.resolve_cash_sale(uuid,uuid,uuid) FROM PUBLIC;
