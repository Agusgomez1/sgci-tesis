ALTER TABLE sgci.sales DROP CONSTRAINT sales_state_check;
ALTER TABLE sgci.sales
  ADD CONSTRAINT sales_state_check CHECK (state IN ('PENDIENTE','CONFIRMADA')),
  ADD COLUMN confirmed_at timestamptz(3),
  ADD COLUMN consolidation_blocker text CHECK (consolidation_blocker IN ('PRODUCT_INACTIVE','INSUFFICIENT_STOCK','CONSOLIDATION_FAILED')),
  ADD COLUMN blocked_at timestamptz(3),
  ADD COLUMN fiscal_obligation text CHECK (fiscal_obligation = 'PENDIENTE'),
  ADD CHECK ((state='CONFIRMADA') = (confirmed_at IS NOT NULL)),
  ADD CHECK ((state='CONFIRMADA') = (fiscal_obligation IS NOT NULL)),
  ADD CHECK ((consolidation_blocker IS NULL) = (blocked_at IS NULL)),
  ADD CHECK (state<>'CONFIRMADA' OR (fixed_at IS NOT NULL AND consolidation_blocker IS NULL));

CREATE TABLE sgci.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL UNIQUE REFERENCES sgci.sales(id),
  revision_id uuid NOT NULL,
  responsible_id uuid NOT NULL REFERENCES sgci.users(id),
  username text NOT NULL,
  display_name text NOT NULL,
  method text NOT NULL CHECK (method='EFECTIVO'),
  amount sgci.ars_amount NOT NULL CHECK (amount>0),
  currency text NOT NULL CHECK (currency='ARS'),
  state text NOT NULL DEFAULT 'PENDIENTE' CHECK (state IN ('PENDIENTE','APROBADO')),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  received_at timestamptz(3),
  FOREIGN KEY (sale_id,revision_id) REFERENCES sgci.sale_revisions(sale_id,id),
  CHECK ((state='APROBADO') = (received_at IS NOT NULL))
);

CREATE FUNCTION sgci.protect_payment_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cobro conservado'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'PENDIENTE' OR NOT EXISTS (SELECT 1 FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id
        WHERE s.id=NEW.sale_id AND s.state='PENDIENTE' AND s.fixed_at IS NOT NULL AND r.id=NEW.revision_id
          AND s.responsible_id=NEW.responsible_id AND s.currency=NEW.currency AND r.total=NEW.amount) THEN
      RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cobro incompatible';
    END IF;
  ELSIF OLD.state<>'PENDIENTE' OR NEW.state<>'APROBADO' OR
      (to_jsonb(NEW)-'state'-'received_at') IS DISTINCT FROM (to_jsonb(OLD)-'state'-'received_at') THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Cobro histórico inmutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_history BEFORE INSERT OR UPDATE OR DELETE ON sgci.payments
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_payment_history();

-- Existing AJUSTE identities remain linked to their reviews without rewriting history.
ALTER TABLE sgci.stock_movements DROP CONSTRAINT stock_movements_id_fkey;
ALTER TABLE sgci.stock_movements DROP CONSTRAINT stock_movements_type_check;
ALTER TABLE sgci.stock_movements
  ADD COLUMN adjustment_id uuid GENERATED ALWAYS AS (CASE WHEN type='AJUSTE' THEN id END) STORED REFERENCES sgci.stock_adjustments(id),
  ADD COLUMN sale_id uuid REFERENCES sgci.sales(id),
  ADD CONSTRAINT stock_movements_type_check CHECK (type IN ('AJUSTE','VENTA')),
  ADD CHECK ((type='AJUSTE' AND sale_id IS NULL) OR (type='VENTA' AND sale_id IS NOT NULL AND difference<0)),
  ADD UNIQUE (sale_id,product_id);

CREATE FUNCTION sgci.protect_sale_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.state='CONFIRMADA' AND NEW IS DISTINCT FROM OLD) OR
      (OLD.consolidation_blocker IS NOT NULL AND
        (NEW.state,NEW.consolidation_blocker,NEW.blocked_at) IS DISTINCT FROM
        (OLD.state,OLD.consolidation_blocker,OLD.blocked_at)) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Resultado conservado; resolución administrativa pendiente';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sales_confirmation BEFORE UPDATE ON sgci.sales
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_sale_confirmation();

CREATE FUNCTION sgci.start_cash_payment(actor_id uuid, sale_id uuid, accepted_revision uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  -- T20 validates the accepted snapshot and locks the active actor, sale and products.
  -- The payment and fixed detail commit together, or neither persists.
  PERFORM sgci.fix_sale_for_collection(actor_id,sale_id,accepted_revision);
  IF EXISTS (SELECT 1 FROM sgci.payments p WHERE p.sale_id=start_cash_payment.sale_id) THEN RETURN; END IF;
  INSERT INTO sgci.payments(sale_id,revision_id,responsible_id,username,display_name,method,amount,currency)
    SELECT s.id,s.current_revision_id,u.id,u.username,u.display_name,'EFECTIVO',r.total,s.currency
    FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id JOIN sgci.users u ON u.id=s.responsible_id
    WHERE s.id=start_cash_payment.sale_id;
END;
$$;

CREATE FUNCTION sgci.receive_cash_payment(actor_id uuid, sale_id uuid, payment_id uuid, received boolean) RETURNS void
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
  IF payment.state='APROBADO' THEN RETURN; END IF;
  UPDATE sgci.payments SET state='APROBADO',received_at=clock_timestamp() WHERE id=payment.id;
END;
$$;

-- Called only after the declaration has committed. No active-account check here:
-- completing an already accepted fact does not grant the disabled user a new action.
CREATE FUNCTION sgci.consolidate_cash_sale(actor_id uuid, sale_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  sale sgci.sales%ROWTYPE;
  payment sgci.payments%ROWTYPE;
  line record;
  new_version bigint;
  confirmed timestamptz(3);
  blocker text;
BEGIN
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id AND responsible_id=actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  SELECT * INTO payment FROM sgci.payments p WHERE p.sale_id=consolidate_cash_sale.sale_id FOR UPDATE;
  IF NOT FOUND OR payment.state<>'APROBADO' THEN
    RAISE EXCEPTION USING ERRCODE='P2101', MESSAGE='Recepción no declarada';
  END IF;
  IF sale.state='CONFIRMADA' OR sale.consolidation_blocker IS NOT NULL THEN RETURN; END IF;
  BEGIN
    PERFORM p.id FROM sgci.products p JOIN sgci.sale_lines l ON l.product_id=p.id
      WHERE l.revision_id=sale.current_revision_id ORDER BY p.id FOR UPDATE OF p;
    IF payment.revision_id<>sale.current_revision_id OR payment.currency<>sale.currency OR
        payment.amount IS DISTINCT FROM (SELECT sum(subtotal) FROM sgci.sale_lines WHERE revision_id=sale.current_revision_id) THEN
      blocker := 'CONSOLIDATION_FAILED';
    ELSIF EXISTS (SELECT 1 FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
        WHERE l.revision_id=sale.current_revision_id AND NOT p.active) THEN
      blocker := 'PRODUCT_INACTIVE';
    ELSIF EXISTS (SELECT 1 FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
        WHERE l.revision_id=sale.current_revision_id AND p.stock<l.quantity) THEN
      blocker := 'INSUFFICIENT_STOCK';
    ELSE
      confirmed := clock_timestamp();
      FOR line IN SELECT l.*,p.stock FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
          WHERE l.revision_id=sale.current_revision_id ORDER BY p.id LOOP
        UPDATE sgci.products SET stock=stock-line.quantity WHERE id=line.product_id RETURNING stock_version INTO new_version;
        INSERT INTO sgci.stock_movements(id,product_id,responsible_id,type,product_code,product_name,username,display_name,
          difference,previous_stock,stock,stock_version,reason,occurred_at,sale_id)
        VALUES(gen_random_uuid(),line.product_id,sale.responsible_id,'VENTA',line.product_code,line.product_name,sale.username,sale.display_name,
          -line.quantity,line.stock,line.stock-line.quantity,new_version,'Confirmación de venta',confirmed,sale.id);
      END LOOP;
      UPDATE sgci.sales SET state='CONFIRMADA',confirmed_at=confirmed,fiscal_obligation='PENDIENTE' WHERE id=sale.id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- The subtransaction rolls back ALL stock/movements/confirmation; the earlier payment survives.
    -- Never expose SQL details or convert approved cash into rejection/refund.
    blocker := 'CONSOLIDATION_FAILED';
  END;
  IF blocker IS NOT NULL THEN
    UPDATE sgci.sales SET consolidation_blocker=blocker,blocked_at=clock_timestamp() WHERE id=sale.id;
  END IF;
END;
$$;

-- Best effort after a connection/statement failure. Locks serialize with a possibly committed confirmation.
CREATE FUNCTION sgci.record_cash_consolidation_failure(actor_id uuid, sale_id uuid, payment_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales%ROWTYPE;
BEGIN
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id AND responsible_id=actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  IF sale.state='PENDIENTE' AND sale.consolidation_blocker IS NULL AND EXISTS
      (SELECT 1 FROM sgci.payments p WHERE p.sale_id=sale.id AND p.id=payment_id AND p.state='APROBADO') THEN
    UPDATE sgci.sales SET consolidation_blocker='CONSOLIDATION_FAILED',blocked_at=clock_timestamp() WHERE id=sale.id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION sgci.start_cash_payment(uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION sgci.receive_cash_payment(uuid,uuid,uuid,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION sgci.consolidate_cash_sale(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION sgci.record_cash_consolidation_failure(uuid,uuid,uuid) FROM PUBLIC;
