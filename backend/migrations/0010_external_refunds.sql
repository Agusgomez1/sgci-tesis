-- A declaration of an external fact; this table never initiates a provider operation.
CREATE TABLE sgci.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL UNIQUE REFERENCES sgci.sales(id),
  payment_id uuid NOT NULL UNIQUE REFERENCES sgci.payments(id),
  method text NOT NULL CHECK (method IN ('EFECTIVO','MERCADO_PAGO','POS')),
  amount sgci.ars_amount NOT NULL CHECK (amount>0),
  currency text NOT NULL CHECK (currency='ARS'),
  refunded_on date NOT NULL CHECK (isfinite(refunded_on)),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500 AND reason !~ '[[:cntrl:]]'),
  responsible_id uuid NOT NULL REFERENCES sgci.users(id),
  username text NOT NULL,
  display_name text NOT NULL,
  registered_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  returned boolean NOT NULL CHECK (returned),
  receipt_reference text CHECK (length(btrim(receipt_reference)) BETWEEN 1 AND 200 AND receipt_reference !~ '[[:cntrl:]]'),
  missing_receipt_reason text CHECK (length(btrim(missing_receipt_reason)) BETWEEN 1 AND 500 AND missing_receipt_reason !~ '[[:cntrl:]]'),
  CONSTRAINT refunds_evidence CHECK (
    (method='EFECTIVO' AND missing_receipt_reason IS NULL) OR
    (method IN ('MERCADO_PAGO','POS') AND ((receipt_reference IS NOT NULL) <> (missing_receipt_reason IS NOT NULL))))
);

CREATE FUNCTION sgci.protect_refund_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sale sgci.sales%ROWTYPE; payment sgci.payments%ROWTYPE; actor sgci.users%ROWTYPE;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION USING ERRCODE='P2201', MESSAGE='Devolución histórica inmutable'; END IF;
  SELECT * INTO actor FROM sgci.users WHERE id=NEW.responsible_id AND active AND role='ADMINISTRADOR' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=NEW.sale_id FOR UPDATE;
  SELECT * INTO payment FROM sgci.payments WHERE id=NEW.payment_id FOR UPDATE;
  IF sale.id IS NULL OR sale.state NOT IN ('PENDIENTE','CONFIRMADA') OR payment.id IS NULL OR
      payment.sale_id IS DISTINCT FROM sale.id OR payment.state<>'APROBADO' OR
      (NEW.method,NEW.amount,NEW.currency) IS DISTINCT FROM (payment.method,payment.amount,payment.currency) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Devolución incompatible con el cobro';
  END IF;
  IF (NEW.username,NEW.display_name) IS DISTINCT FROM (actor.username,actor.display_name) OR
      NEW.refunded_on > (clock_timestamp() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date THEN
    RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Datos de devolución inválidos';
  END IF;
  -- Create a row version without changing commercial data. A confirmation using an
  -- older REPEATABLE READ snapshot must fail serialization instead of missing this refund.
  UPDATE sgci.sales SET id=id WHERE id=sale.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER refunds_history BEFORE INSERT OR UPDATE OR DELETE ON sgci.refunds
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_refund_history();

CREATE FUNCTION sgci.prevent_refunded_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state='PENDIENTE' AND NEW.state='CONFIRMADA' AND EXISTS (SELECT 1 FROM sgci.refunds WHERE sale_id=OLD.id) THEN
    RAISE EXCEPTION USING ERRCODE='P2202', MESSAGE='Venta pendiente devuelta';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sales_refund_guard BEFORE UPDATE ON sgci.sales
  FOR EACH ROW EXECUTE FUNCTION sgci.prevent_refunded_confirmation();

CREATE FUNCTION sgci.record_refund(actor_id uuid, sale_id uuid, payment_id uuid, amount numeric, refunded_on date,
  reason text, returned boolean, receipt_reference text, missing_receipt_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor sgci.users%ROWTYPE; sale sgci.sales%ROWTYPE; payment sgci.payments%ROWTYPE; existing sgci.refunds%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active AND role='ADMINISTRADOR' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  IF returned IS DISTINCT FROM true OR amount IS NULL OR amount<=0 OR refunded_on IS NULL OR NOT isfinite(refunded_on) OR
      reason IS NULL OR length(btrim(reason)) NOT BETWEEN 1 AND 500 OR reason ~ '[[:cntrl:]]' OR
      (receipt_reference IS NOT NULL AND (length(btrim(receipt_reference)) NOT BETWEEN 1 AND 200 OR receipt_reference ~ '[[:cntrl:]]')) OR
      (missing_receipt_reason IS NOT NULL AND (length(btrim(missing_receipt_reason)) NOT BETWEEN 1 AND 500 OR missing_receipt_reason ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Declaración completa requerida';
  END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=record_refund.sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  SELECT * INTO payment FROM sgci.payments p WHERE p.sale_id=sale.id FOR UPDATE;
  IF payment.id IS NULL OR payment.id IS DISTINCT FROM payment_id THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Consultar el cobro vigente';
  END IF;
  IF (payment.method='EFECTIVO' AND missing_receipt_reason IS NOT NULL) OR
      (payment.method<>'EFECTIVO' AND ((receipt_reference IS NULL) = (missing_receipt_reason IS NULL))) THEN
    RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Constancia o justificación requerida según medio';
  END IF;
  SELECT * INTO existing FROM sgci.refunds r WHERE r.sale_id=sale.id;
  IF FOUND THEN
    IF (existing.payment_id,existing.amount,existing.refunded_on,existing.reason,existing.returned,existing.receipt_reference,existing.missing_receipt_reason)
        IS DISTINCT FROM (payment_id,amount,refunded_on,btrim(reason),returned,btrim(receipt_reference),btrim(missing_receipt_reason)) THEN
      RAISE EXCEPTION USING ERRCODE='P2201', MESSAGE='Devolución ya registrada con otros datos';
    END IF;
    RETURN;
  END IF;
  INSERT INTO sgci.refunds(sale_id,payment_id,method,amount,currency,refunded_on,reason,responsible_id,username,display_name,
    returned,receipt_reference,missing_receipt_reason)
  VALUES(sale.id,payment.id,payment.method,amount,payment.currency,refunded_on,btrim(reason),actor.id,actor.username,actor.display_name,
    returned,btrim(receipt_reference),btrim(missing_receipt_reason));
END;
$$;
REVOKE ALL ON FUNCTION sgci.record_refund(uuid,uuid,uuid,numeric,date,text,boolean,text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sgci.complete_cash_sale(actor_id uuid, sale_id uuid, administrative boolean) RETURNS void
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
  IF EXISTS (SELECT 1 FROM sgci.refunds r WHERE r.sale_id=sale.id) THEN
    IF administrative THEN RAISE EXCEPTION USING ERRCODE='P2202', MESSAGE='Venta pendiente devuelta'; END IF;
    RETURN;
  END IF;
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
