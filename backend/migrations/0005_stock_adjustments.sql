ALTER TABLE sgci.products ADD COLUMN stock_version bigint NOT NULL DEFAULT 0 CHECK (stock_version >= 0);

-- Every balance writer participates, including later sales/annulments. Catalog edits do not.
CREATE FUNCTION sgci.advance_stock_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.stock_version := OLD.stock_version + CASE WHEN NEW.stock IS DISTINCT FROM OLD.stock THEN 1 ELSE 0 END;
  RETURN NEW;
END;
$$;
CREATE TRIGGER products_stock_version BEFORE UPDATE ON sgci.products
  FOR EACH ROW EXECUTE FUNCTION sgci.advance_stock_version();

CREATE TABLE sgci.stock_adjustments (
  id uuid PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES sgci.products(id) ON DELETE RESTRICT,
  responsible_id uuid NOT NULL REFERENCES sgci.users(id) ON DELETE RESTRICT,
  product_code text NOT NULL,
  product_name text NOT NULL,
  username text NOT NULL,
  display_name text NOT NULL,
  previous_stock integer NOT NULL CHECK (previous_stock >= 0),
  expected_version bigint NOT NULL CHECK (expected_version >= 0),
  counted_stock integer NOT NULL CHECK (counted_stock >= 0),
  reason text NOT NULL CHECK (reason = btrim(reason) AND length(reason) BETWEEN 1 AND 1000),
  reviewed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  confirmed_at timestamptz(3)
);

-- T17 records AJUSTE only. VENTA/ANULACION and their sale FK belong to T21/T43.
CREATE TABLE sgci.stock_movements (
  id uuid PRIMARY KEY REFERENCES sgci.stock_adjustments(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES sgci.products(id) ON DELETE RESTRICT,
  responsible_id uuid NOT NULL REFERENCES sgci.users(id) ON DELETE RESTRICT,
  type text NOT NULL CHECK (type = 'AJUSTE'),
  product_code text NOT NULL,
  product_name text NOT NULL,
  username text NOT NULL,
  display_name text NOT NULL,
  difference integer NOT NULL CHECK (difference <> 0),
  previous_stock integer NOT NULL CHECK (previous_stock >= 0),
  stock integer NOT NULL CHECK (stock >= 0 AND stock - previous_stock = difference),
  stock_version bigint NOT NULL CHECK (stock_version > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  occurred_at timestamptz(3) NOT NULL,
  UNIQUE (product_id, stock_version)
);
CREATE INDEX stock_movements_period ON sgci.stock_movements(product_id, occurred_at);

CREATE FUNCTION sgci.protect_stock_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El historial de stock es inmutable';
END;
$$;
CREATE TRIGGER stock_movements_immutable BEFORE UPDATE OR DELETE ON sgci.stock_movements
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_stock_history();

CREATE FUNCTION sgci.protect_stock_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'La revisión de stock se conserva'; END IF;
  IF OLD.confirmed_at IS NOT NULL OR NEW.confirmed_at IS NULL OR
      (to_jsonb(NEW) - 'confirmed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'confirmed_at') THEN
    RAISE EXCEPTION 'La revisión confirmada no puede modificarse';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_adjustments_immutable BEFORE UPDATE OR DELETE ON sgci.stock_adjustments
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_stock_review();

-- Narrow database capability: the HTTP role never receives direct UPDATE(stock) or history writes.
-- All names are qualified and PUBLIC execution is revoked in this migration's transaction.
CREATE FUNCTION sgci.confirm_stock_adjustment(review_id uuid, actor_id uuid)
RETURNS sgci.stock_adjustments LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  review sgci.stock_adjustments;
  product sgci.products;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sgci.users WHERE id = actor_id AND active AND role = 'ADMINISTRADOR') THEN
    RAISE EXCEPTION USING ERRCODE = 'P1703', MESSAGE = 'Acceso no autorizado';
  END IF;
  SELECT * INTO review FROM sgci.stock_adjustments WHERE id = review_id AND responsible_id = actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P1702', MESSAGE = 'Revisión inexistente'; END IF;
  -- Replays return the original outcome, even after subsequent legitimate balance changes.
  IF review.confirmed_at IS NOT NULL THEN RETURN review; END IF;
  SELECT * INTO STRICT product FROM sgci.products WHERE id = review.product_id FOR UPDATE;
  IF product.stock_version <> review.expected_version OR product.stock <> review.previous_stock THEN
    RAISE EXCEPTION USING ERRCODE = 'P1701', MESSAGE = 'El saldo cambió; revisar nuevamente';
  END IF;
  UPDATE sgci.stock_adjustments SET confirmed_at = clock_timestamp() WHERE id = review.id RETURNING * INTO review;
  IF review.counted_stock <> product.stock THEN
    UPDATE sgci.products SET stock = review.counted_stock WHERE id = product.id RETURNING * INTO product;
    INSERT INTO sgci.stock_movements (id,product_id,responsible_id,type,product_code,product_name,username,display_name,
      difference,previous_stock,stock,stock_version,reason,occurred_at)
    VALUES (review.id,review.product_id,review.responsible_id,'AJUSTE',review.product_code,review.product_name,
      review.username,review.display_name,review.counted_stock-review.previous_stock,review.previous_stock,
      review.counted_stock,product.stock_version,review.reason,review.confirmed_at);
  END IF;
  RETURN review;
END;
$$;
REVOKE ALL ON FUNCTION sgci.confirm_stock_adjustment(uuid,uuid) FROM PUBLIC;
