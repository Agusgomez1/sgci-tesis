-- C collation makes equality and the allowed ASCII alphabet independent of locale.
ALTER TABLE sgci.products
  ADD COLUMN barcode text COLLATE "C",
  ADD COLUMN barcode_version bigint NOT NULL DEFAULT 0 CHECK (barcode_version >= 0),
  ADD CONSTRAINT products_barcode_format CHECK
    (barcode IS NULL OR (length(barcode) BETWEEN 1 AND 64 AND barcode !~ '[^A-Za-z0-9._-]')),
  ADD CONSTRAINT products_barcode_key UNIQUE (barcode);

-- Retain a version even after removal/reuse, including A -> B -> A changes.
-- Application roles cannot supply or update this column themselves.
CREATE FUNCTION sgci.version_product_barcode() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.barcode IS DISTINCT FROM OLD.barcode THEN
    NEW.barcode_version := OLD.barcode_version + 1;
  ELSE
    NEW.barcode_version := OLD.barcode_version;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER products_barcode_version BEFORE UPDATE ON sgci.products
  FOR EACH ROW EXECUTE FUNCTION sgci.version_product_barcode();
