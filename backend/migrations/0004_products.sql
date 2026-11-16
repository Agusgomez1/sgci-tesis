CREATE TABLE sgci.products (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code = btrim(code) AND length(code) BETWEEN 1 AND 64 AND code !~ E'[\\r\\n]'),
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120 AND name !~ E'[\\r\\n]'),
  description text NOT NULL CHECK (length(description) <= 2000),
  price sgci.ars_amount NOT NULL CHECK (price > 0),
  minimum_stock integer NOT NULL CHECK (minimum_stock >= 0),
  stock integer NOT NULL DEFAULT 0 CHECK (stock >= 0),
  active boolean NOT NULL DEFAULT true
);
CREATE INDEX products_active ON sgci.products (id) WHERE active;
CREATE INDEX products_low_stock ON sgci.products (id) WHERE active AND stock <= minimum_stock;

-- Commercial codes may change; references always use the immutable UUID.
CREATE FUNCTION sgci.protect_product_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los productos se desactivan, no se eliminan';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'La identidad interna del producto es inmutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER products_identity BEFORE UPDATE OR DELETE ON sgci.products
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_product_identity();
