ALTER TABLE sgci.sales DROP CONSTRAINT sales_state_check;
ALTER TABLE sgci.sales ADD CONSTRAINT sales_state_check CHECK(state IN ('PENDIENTE','CONFIRMADA','CANCELADA','ANULADA'));
-- The original confirmation date, fiscal obligation and administrative confirmation survive annulment.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname,pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE conrelid='sgci.sales'::regclass AND contype='c'
    AND position('state = ''CONFIRMADA''::text' IN pg_get_constraintdef(oid))>0 LOOP
    EXECUTE format('ALTER TABLE sgci.sales DROP CONSTRAINT %I',c.conname);
    EXECUTE format('ALTER TABLE sgci.sales ADD CONSTRAINT %I %s',c.conname,
      replace(c.def,'state = ''CONFIRMADA''::text','state IN (''CONFIRMADA'',''ANULADA'')'));
  END LOOP;
END $$;
DROP TRIGGER sales_confirmation ON sgci.sales;
CREATE TRIGGER sales_confirmation BEFORE UPDATE ON sgci.sales FOR EACH ROW
  WHEN (OLD.state<>'ANULADA' AND NEW.state<>'ANULADA') EXECUTE FUNCTION sgci.protect_sale_confirmation();
CREATE FUNCTION sgci.guard_fiscal_annulment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF OLD.state<>'CONFIRMADA' OR NEW.state<>'ANULADA' OR to_jsonb(OLD)-'state' IS DISTINCT FROM to_jsonb(NEW)-'state'
     OR NOT EXISTS(SELECT FROM sgci.fiscal_annulments WHERE sale_id=OLD.id) THEN
    RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Transición fiscal no autorizada';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fiscal_closure_guard BEFORE UPDATE ON sgci.sales FOR EACH ROW
  WHEN (OLD.state='ANULADA' OR NEW.state='ANULADA') EXECUTE FUNCTION sgci.guard_fiscal_annulment();

ALTER TABLE sgci.stock_movements DROP CONSTRAINT stock_movements_type_check,
  DROP CONSTRAINT stock_movements_sale_id_product_id_key;
DO $$
DECLARE previous name;
BEGIN
  SELECT conname INTO STRICT previous FROM pg_constraint WHERE conrelid='sgci.stock_movements'::regclass
    AND contype='c' AND pg_get_constraintdef(oid) LIKE '%sale_id%' AND pg_get_constraintdef(oid) LIKE '%VENTA%';
  EXECUTE format('ALTER TABLE sgci.stock_movements DROP CONSTRAINT %I',previous);
END $$;
ALTER TABLE sgci.stock_movements ADD UNIQUE(sale_id,product_id,type),
  ADD CHECK ((type='AJUSTE' AND sale_id IS NULL) OR (type='VENTA' AND sale_id IS NOT NULL AND difference<0)
    OR (type='ANULACION' AND sale_id IS NOT NULL AND difference>0));

CREATE FUNCTION sgci.restore_annulled_stock(actor_id uuid,target uuid,revision uuid,source text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor sgci.users; line record; version bigint;
BEGIN
  SELECT * INTO STRICT actor FROM sgci.users WHERE id=actor_id;
  FOR line IN SELECT l.*,p.stock FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
      WHERE revision_id=revision ORDER BY p.id FOR UPDATE OF p LOOP
    IF NOT EXISTS(SELECT FROM sgci.stock_movements WHERE sale_id=target AND product_id=line.product_id AND type='VENTA' AND difference=-line.quantity) THEN
      RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Movimiento de venta incompatible';
    END IF;
    UPDATE sgci.products SET stock=stock+line.quantity WHERE id=line.product_id RETURNING stock_version INTO version;
    INSERT INTO sgci.stock_movements(id,product_id,responsible_id,type,product_code,product_name,username,display_name,
      difference,previous_stock,stock,stock_version,reason,occurred_at,sale_id)
    VALUES(gen_random_uuid(),line.product_id,actor_id,'ANULACION',line.product_code,line.product_name,actor.username,actor.display_name,
      line.quantity,line.stock,line.stock+line.quantity,version,source,clock_timestamp(),target);
  END LOOP;
  UPDATE sgci.sales SET state='ANULADA' WHERE id=target;
END $$;
REVOKE ALL ON FUNCTION sgci.restore_annulled_stock(uuid,uuid,uuid,text),sgci.guard_fiscal_annulment() FROM PUBLIC;
