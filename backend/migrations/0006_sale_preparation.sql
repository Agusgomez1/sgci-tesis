CREATE TABLE sgci.sales (
  id uuid PRIMARY KEY,
  responsible_id uuid NOT NULL REFERENCES sgci.users(id),
  username text NOT NULL,
  display_name text NOT NULL,
  state text NOT NULL DEFAULT 'PENDIENTE' CHECK (state = 'PENDIENTE'),
  currency text NOT NULL DEFAULT 'ARS' CHECK (currency = 'ARS'),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  current_revision_id uuid NOT NULL,
  fixed_at timestamptz(3)
);
CREATE TABLE sgci.sale_revisions (
  id uuid PRIMARY KEY,
  sale_id uuid NOT NULL REFERENCES sgci.sales(id),
  reviewed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  total sgci.ars_amount NOT NULL CHECK (total > 0),
  UNIQUE (sale_id, id)
);
ALTER TABLE sgci.sales ADD CONSTRAINT sales_current_revision_fk
  FOREIGN KEY (id, current_revision_id) REFERENCES sgci.sale_revisions(sale_id, id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE sgci.sale_lines (
  revision_id uuid NOT NULL REFERENCES sgci.sale_revisions(id),
  product_id uuid NOT NULL REFERENCES sgci.products(id),
  product_code text NOT NULL,
  product_name text NOT NULL,
  product_description text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price sgci.ars_amount NOT NULL CHECK (unit_price > 0),
  subtotal sgci.ars_amount NOT NULL CHECK (subtotal = quantity::numeric * unit_price),
  PRIMARY KEY (revision_id, product_id)
);
CREATE INDEX sales_responsible ON sgci.sales(responsible_id, id);

CREATE FUNCTION sgci.protect_sale_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_TABLE_NAME <> 'sales' THEN
    RAISE EXCEPTION USING ERRCODE = 'P2005', MESSAGE = 'Historia de venta inmutable';
  END IF;
  IF (NEW.id,NEW.responsible_id,NEW.username,NEW.display_name,NEW.created_at,NEW.currency)
      IS DISTINCT FROM (OLD.id,OLD.responsible_id,OLD.username,OLD.display_name,OLD.created_at,OLD.currency)
      OR (OLD.fixed_at IS NOT NULL AND
          (NEW.fixed_at,NEW.current_revision_id) IS DISTINCT FROM (OLD.fixed_at,OLD.current_revision_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'P2005', MESSAGE = 'Identidad o detalle fijado inmutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sales_history BEFORE UPDATE OR DELETE ON sgci.sales
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_sale_history();
CREATE TRIGGER sale_revisions_history BEFORE UPDATE OR DELETE ON sgci.sale_revisions
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_sale_history();
CREATE TRIGGER sale_lines_history BEFORE UPDATE OR DELETE ON sgci.sale_lines
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_sale_history();

-- Only these functions write preparation data; HTTP has no direct table write grants.
CREATE FUNCTION sgci.prepare_sale(actor_id uuid, sale_id uuid, expected_revision uuid, items jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor sgci.users%ROWTYPE;
  sale sgci.sales%ROWTYPE;
  item jsonb;
  normalized jsonb;
  existing jsonb;
  v_revision_id uuid := gen_random_uuid();
  amount numeric;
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
      RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Referencia reutilizada con otro detalle';
    END IF;
    RETURN sale.current_revision_id;
  END IF;
  IF sale.fixed_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='P2005', MESSAGE='Detalle fijado'; END IF;
  IF sale.id IS NOT NULL AND sale.current_revision_id <> expected_revision THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Revisión desactualizada';
  END IF;
  -- A stable catalog snapshot; locks end at commit and never reserve stock.
  PERFORM p.id FROM sgci.products p JOIN jsonb_to_recordset(normalized) AS i("productId" uuid,quantity integer)
    ON p.id=i."productId" ORDER BY p.id FOR SHARE OF p;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(normalized) AS i("productId" uuid,quantity integer)
      LEFT JOIN sgci.products p ON p.id=i."productId" WHERE p.id IS NULL OR NOT p.active OR p.stock<i.quantity) THEN
    RAISE EXCEPTION USING ERRCODE='P2006', MESSAGE='Producto o stock no disponible';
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

-- Internal boundary for a future payment transaction, not a payment or confirmation endpoint.
CREATE FUNCTION sgci.fix_sale_for_collection(actor_id uuid, sale_id uuid, accepted_revision uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE sale sgci.sales%ROWTYPE;
BEGIN
  PERFORM id FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  SELECT * INTO sale FROM sgci.sales WHERE id=sale_id FOR UPDATE;
  IF NOT FOUND OR sale.responsible_id <> actor_id THEN
    RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible';
  END IF;
  IF accepted_revision IS NULL OR accepted_revision <> sale.current_revision_id THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Revisión desactualizada';
  END IF;
  IF sale.fixed_at IS NOT NULL THEN RETURN; END IF;
  PERFORM p.id FROM sgci.products p JOIN sgci.sale_lines l ON l.product_id=p.id
    WHERE l.revision_id=accepted_revision ORDER BY p.id FOR UPDATE OF p;
  IF EXISTS (SELECT 1 FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
      WHERE l.revision_id=accepted_revision AND (NOT p.active OR p.stock<l.quantity)) THEN
    RAISE EXCEPTION USING ERRCODE='P2006', MESSAGE='Producto o stock no disponible';
  END IF;
  IF EXISTS (SELECT 1 FROM sgci.sale_lines l JOIN sgci.products p ON p.id=l.product_id
      WHERE l.revision_id=accepted_revision AND
      (p.price,p.code,p.name,p.description) IS DISTINCT FROM (l.unit_price,l.product_code,l.product_name,l.product_description)) THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Revisar y aceptar el detalle vigente';
  END IF;
  IF (SELECT total FROM sgci.sale_revisions WHERE id=accepted_revision) IS DISTINCT FROM
      (SELECT sum(subtotal) FROM sgci.sale_lines WHERE revision_id=accepted_revision) THEN
    RAISE EXCEPTION USING ERRCODE='P2002', MESSAGE='Detalle inconsistente';
  END IF;
  UPDATE sgci.sales SET fixed_at=clock_timestamp() WHERE id=sale_id;
END;
$$;
REVOKE ALL ON FUNCTION sgci.prepare_sale(uuid,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION sgci.fix_sale_for_collection(uuid,uuid,uuid) FROM PUBLIC;
