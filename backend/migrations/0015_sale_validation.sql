-- Evidence is produced by the rejecting validation, never reconstructed after rollback.
-- Existing records intentionally retain NULL: no historical cause can be inferred from today's catalog.
ALTER TABLE sgci.sales ADD COLUMN consolidation_validation jsonb;

CREATE FUNCTION sgci.sale_validation(phase text, revision uuid, issues jsonb) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('phase',phase,'observedAt',clock_timestamp()::timestamptz(3),'revisionId',revision,'issues',issues);
$$;
REVOKE ALL ON FUNCTION sgci.sale_validation(text,uuid,jsonb) FROM PUBLIC;

-- Caller has already authorized the sale and locked these products in UUID order.
-- An inactive product exposes no price/stock; API also masks its activity for a cashier.
CREATE FUNCTION sgci.sale_product_issues(items jsonb, revision uuid, compare_prices boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH requested AS (
    SELECT i."productId" id,i.quantity FROM jsonb_to_recordset(items) AS i("productId" uuid,quantity integer)
    UNION ALL SELECT product_id,quantity FROM sgci.sale_lines WHERE items IS NULL AND revision_id=revision
  ), checked AS (
    SELECT i.*,p.active,p.stock,p.price,p.code,p.name,p.description,
      l.unit_price,l.product_code,l.product_name,l.product_description,p.id present
    FROM requested i LEFT JOIN sgci.products p ON p.id=i.id
    LEFT JOIN sgci.sale_lines l ON l.product_id=i.id AND l.revision_id=revision
  ), problems AS (
    SELECT c.id,v.issue FROM checked c CROSS JOIN LATERAL (
      SELECT jsonb_build_object('reason','PRODUCT_UNAVAILABLE','productId',c.id) issue WHERE c.present IS NULL
      UNION ALL SELECT jsonb_build_object('reason','PRODUCT_INACTIVE','productId',c.id) WHERE NOT c.active
      UNION ALL SELECT jsonb_build_object('reason','INSUFFICIENT_STOCK','productId',c.id,'requested',c.quantity,'available',c.stock)
        WHERE c.active AND c.stock<c.quantity
      UNION ALL SELECT jsonb_build_object('reason','PRICE_CHANGED','productId',c.id,'previous',c.unit_price::text,'current',c.price::text)
        WHERE compare_prices AND c.active AND c.unit_price IS DISTINCT FROM c.price
      UNION ALL SELECT jsonb_build_object('reason','CATALOG_CHANGED','productId',c.id)
        WHERE compare_prices AND c.active AND (c.code,c.name,c.description) IS DISTINCT FROM (c.product_code,c.product_name,c.product_description)
    ) v
  ) SELECT coalesce(jsonb_agg(issue ORDER BY id,issue->>'reason'),'[]'::jsonb) FROM problems;
$$;
REVOKE ALL ON FUNCTION sgci.sale_product_issues(jsonb,uuid,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sgci.prepare_sale(actor_id uuid, sale_id uuid, expected_revision uuid, items jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor sgci.users%ROWTYPE;
  sale sgci.sales%ROWTYPE;
  item jsonb;
  normalized jsonb;
  existing jsonb;
  v_revision_id uuid := gen_random_uuid();
  amount numeric;
  issues jsonb;
BEGIN
  SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  -- Also serializes creation/replay when the sale row does not exist yet.
  PERFORM pg_advisory_xact_lock(hashtextextended(sale_id::text, 2006));
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id FOR UPDATE;
  IF FOUND AND sale.responsible_id <> actor_id THEN
    RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible';
  END IF;
  IF expected_revision IS NOT NULL AND sale.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible';
  END IF;
  IF items IS NULL THEN
    IF expected_revision IS NULL THEN RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Entrada inválida'; END IF;
    SELECT jsonb_agg(jsonb_build_object('productId',product_id,'quantity',quantity) ORDER BY product_id)
      INTO items FROM sgci.sale_lines WHERE revision_id=sale.current_revision_id;
  END IF;
  IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)=0 THEN
    RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Entrada inválida';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(items) LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR
        item - 'productId' - 'quantity' <> '{}'::jsonb OR
        jsonb_typeof(item->'productId') IS DISTINCT FROM 'string' OR
        (item->>'productId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR
        jsonb_typeof(item->'quantity') IS DISTINCT FROM 'number' OR
        (item->>'quantity') !~ '^[1-9][0-9]*$' THEN
      RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Entrada inválida';
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(items) i
      GROUP BY (i->>'productId')::uuid HAVING sum((i->>'quantity')::numeric)>2147483647) THEN
    RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Cantidad fuera de rango';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('productId',id,'quantity',quantity) ORDER BY id) INTO normalized
    FROM (SELECT (i->>'productId')::uuid id,sum((i->>'quantity')::numeric)::integer quantity
      FROM jsonb_array_elements(items) i GROUP BY (i->>'productId')::uuid) n;
  IF sale.id IS NOT NULL AND expected_revision IS NULL THEN
    SELECT jsonb_agg(jsonb_build_object('productId',product_id,'quantity',quantity) ORDER BY product_id)
      INTO existing FROM sgci.sale_lines WHERE revision_id=sale.current_revision_id;
    IF existing IS DISTINCT FROM normalized THEN
      RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Referencia reutilizada con otro detalle', DETAIL=sgci.sale_validation('PREPARE',sale.current_revision_id,jsonb_build_array(jsonb_build_object('reason','REVISION_CHANGED')))::text;
    END IF;
    RETURN sale.current_revision_id;
  END IF;
  IF sale.fixed_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='P2005', MESSAGE='Detalle fijado', DETAIL=sgci.sale_validation('PREPARE',sale.current_revision_id,jsonb_build_array(jsonb_build_object('reason','DETAIL_FIXED')))::text; END IF;
  IF sale.id IS NOT NULL AND sale.current_revision_id <> expected_revision THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Revisión desactualizada', DETAIL=sgci.sale_validation('PREPARE',sale.current_revision_id,jsonb_build_array(jsonb_build_object('reason','REVISION_CHANGED')))::text;
  END IF;
  IF sale.state<>'PENDIENTE' THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Venta cerrada',
      DETAIL=sgci.sale_validation('PREPARE',sale.current_revision_id,jsonb_build_array(jsonb_build_object('reason','STATE_CHANGED')))::text;
  END IF;
  -- A stable catalog snapshot; locks end at commit and never reserve stock.
  PERFORM p.id FROM sgci.products p JOIN jsonb_to_recordset(normalized) AS i("productId" uuid,quantity integer)
    ON p.id=i."productId" ORDER BY p.id FOR SHARE OF p;
  issues := sgci.sale_product_issues(normalized,NULL,false);
  IF jsonb_array_length(issues)>0 THEN
    RAISE EXCEPTION USING ERRCODE='P2006', MESSAGE='Producto o stock no disponible',
      DETAIL=sgci.sale_validation('PREPARE',sale.current_revision_id,issues)::text;
  END IF;
  SELECT sum(p.price*i.quantity) INTO amount FROM jsonb_to_recordset(normalized) AS i("productId" uuid,quantity integer)
    JOIN sgci.products p ON p.id=i."productId";
  IF sale.id IS NULL THEN
    INSERT INTO sgci.sales(id,responsible_id,username,display_name,current_revision_id)
      VALUES(sale_id,actor.id,actor.username,actor.display_name,v_revision_id);
  END IF;
  INSERT INTO sgci.sale_revisions(id,sale_id,total) VALUES(v_revision_id,sale_id,amount);
  INSERT INTO sgci.sale_lines(revision_id,product_id,product_code,product_name,product_description,quantity,unit_price,subtotal)
    SELECT v_revision_id,p.id,p.code,p.name,p.description,i.quantity,p.price,p.price*i.quantity
    FROM jsonb_to_recordset(normalized) AS i("productId" uuid,quantity integer) JOIN sgci.products p ON p.id=i."productId";
  UPDATE sgci.sales SET current_revision_id=v_revision_id WHERE id=sale_id;
  RETURN v_revision_id;
END;
$$;

CREATE OR REPLACE FUNCTION sgci.fix_sale_for_collection(actor_id uuid, sale_id uuid, accepted_revision uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE sale sgci.sales%ROWTYPE; issues jsonb;
BEGIN
  PERFORM id FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id FOR UPDATE;
  IF NOT FOUND OR sale.responsible_id <> actor_id THEN
    RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible';
  END IF;
  IF accepted_revision IS NULL OR accepted_revision <> sale.current_revision_id THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Revisión desactualizada', DETAIL=sgci.sale_validation('COLLECTION',sale.current_revision_id,jsonb_build_array(jsonb_build_object('reason','REVISION_CHANGED')))::text;
  END IF;
  IF sale.fixed_at IS NOT NULL THEN RETURN; END IF;
  PERFORM p.id FROM sgci.products p JOIN sgci.sale_lines l ON l.product_id=p.id
    WHERE l.revision_id=accepted_revision ORDER BY p.id FOR UPDATE OF p;
  issues := sgci.sale_product_issues(NULL,accepted_revision,true);
  IF jsonb_array_length(issues)>0 THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(issues) i WHERE i->>'reason' IN ('PRODUCT_UNAVAILABLE','PRODUCT_INACTIVE','INSUFFICIENT_STOCK')) THEN
      RAISE EXCEPTION USING ERRCODE='P2006', MESSAGE='Producto o stock no disponible',
        DETAIL=sgci.sale_validation('COLLECTION',accepted_revision,issues)::text;
    END IF;
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Revisar y aceptar el detalle vigente',
      DETAIL=sgci.sale_validation('COLLECTION',accepted_revision,issues)::text;
  END IF;
  IF (SELECT total FROM sgci.sale_revisions WHERE id=accepted_revision) IS DISTINCT FROM
      (SELECT sum(subtotal) FROM sgci.sale_lines WHERE revision_id=accepted_revision) THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Detalle inconsistente', DETAIL=sgci.sale_validation('COLLECTION',sale.current_revision_id,jsonb_build_array(jsonb_build_object('reason','DETAIL_INCONSISTENT')))::text;
  END IF;
  UPDATE sgci.sales SET fixed_at=clock_timestamp() WHERE id=sale_id;
END;
$$;

CREATE OR REPLACE FUNCTION sgci.complete_cash_sale(actor_id uuid, sale_id uuid, administrative boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  actor sgci.users%ROWTYPE; sale sgci.sales%ROWTYPE; payment sgci.payments%ROWTYPE;
  line record; new_version bigint; confirmed timestamptz(3); blocker text; issues jsonb; validation jsonb;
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
  IF sale.state<>'PENDIENTE' THEN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Venta cerrada', DETAIL=sgci.sale_validation('CONSOLIDATION',sale.current_revision_id,jsonb_build_array(jsonb_build_object('reason','STATE_CHANGED')))::text; END IF;
  IF EXISTS (SELECT 1 FROM sgci.refunds r WHERE r.sale_id=sale.id) THEN
    IF administrative THEN RAISE EXCEPTION USING ERRCODE='P2202', MESSAGE='Venta pendiente devuelta'; END IF;
    RETURN;
  END IF;
  IF sale.consolidation_blocker IS NOT NULL AND NOT administrative THEN RETURN; END IF;
  BEGIN
    PERFORM p.id FROM sgci.products p JOIN sgci.sale_lines l ON l.product_id=p.id
      WHERE l.revision_id=sale.current_revision_id ORDER BY p.id FOR UPDATE OF p;
    issues := sgci.sale_product_issues(NULL,sale.current_revision_id,false);
    IF payment.revision_id<>sale.current_revision_id OR payment.currency<>sale.currency OR
        payment.amount IS DISTINCT FROM (SELECT sum(subtotal) FROM sgci.sale_lines WHERE revision_id=sale.current_revision_id) THEN
      blocker := 'CONSOLIDATION_FAILED';
      issues := jsonb_build_array(jsonb_build_object('reason','DETAIL_INCONSISTENT'));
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
      UPDATE sgci.sales SET state='CONFIRMADA',confirmed_at=confirmed,fiscal_obligation='PENDIENTE',consolidation_blocker=NULL,blocked_at=NULL,consolidation_validation=NULL,
        resolution_kind=CASE WHEN administrative THEN 'CONFIRMACION' END,resolved_by=actor.id,resolved_username=actor.username,
        resolved_display_name=actor.display_name,resolved_at=CASE WHEN administrative THEN confirmed END,
        resolved_blocker=CASE WHEN administrative THEN sale.consolidation_blocker END,
        resolved_blocked_at=CASE WHEN administrative THEN sale.blocked_at END,
        cash_not_received=CASE WHEN administrative THEN false END WHERE id=sale.id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    blocker := 'CONSOLIDATION_FAILED';
    issues := jsonb_build_array(jsonb_build_object('reason','CONSOLIDATION_FAILED'));
  END;
  IF blocker IS NOT NULL THEN
    validation := sgci.sale_validation('CONSOLIDATION',sale.current_revision_id,issues);
    IF administrative THEN RAISE EXCEPTION USING ERRCODE='P2006', MESSAGE='La operación continúa pendiente', DETAIL=validation::text; END IF;
    UPDATE sgci.sales SET consolidation_blocker=blocker,blocked_at=(validation->>'observedAt')::timestamptz,consolidation_validation=validation WHERE id=sale.id;
  END IF;
END;
$$;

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
        (NEW.state,NEW.consolidation_blocker,NEW.blocked_at,NEW.consolidation_validation) IS DISTINCT FROM
        (OLD.state,OLD.consolidation_blocker,OLD.blocked_at,OLD.consolidation_validation) AND NOT
        (refunded_closure OR (NEW.state='CONFIRMADA' AND NEW.resolution_kind='CONFIRMACION' AND NEW.resolved_by IS NOT NULL AND
         EXISTS (SELECT 1 FROM sgci.users WHERE id=NEW.resolved_by AND active AND role='ADMINISTRADOR')))) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Resultado histórico conservado';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION sgci.cancel_refunded_sale(actor_id uuid, sale_id uuid, revision_id uuid, payment_id uuid, refund_id uuid, confirmed boolean) RETURNS void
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
    resolved_blocked_at=sale.blocked_at,consolidation_blocker=NULL,blocked_at=NULL,consolidation_validation=NULL WHERE id=sale.id;
END;
$$;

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
  PERFORM sgci.fix_sale_for_collection(actor_id,sale_id,accepted_revision);
  IF EXISTS (SELECT 1 FROM sgci.payments p WHERE p.sale_id=start_cash_payment.sale_id) THEN RETURN; END IF;
  INSERT INTO sgci.payments(sale_id,revision_id,responsible_id,username,display_name,method,amount,currency)
    SELECT s.id,s.current_revision_id,u.id,u.username,u.display_name,'EFECTIVO',r.total,s.currency
    FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id JOIN sgci.users u ON u.id=s.responsible_id
    WHERE s.id=start_cash_payment.sale_id;
END;
$$;
