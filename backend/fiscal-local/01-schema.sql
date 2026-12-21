-- Install as owner, in a NEW dedicated database before inserting any sales.
DO $$
BEGIN
  IF current_database() <> 'sgci_fiscal_local_test' OR current_user <> 'sgci_fiscal_owner'
     OR EXISTS (SELECT FROM sgci.sales) OR EXISTS (SELECT FROM sgci.users)
     OR EXISTS (SELECT FROM sgci.products)
     OR current_setting('sgci.restore_quarantine', true) = 'on' THEN
    RAISE EXCEPTION 'Se requiere una instalación fiscal sintética nueva';
  END IF;
END $$;

CREATE TABLE sgci.fiscal_sources (
  sale_id uuid PRIMARY KEY REFERENCES sgci.sales(id),
  provenance text NOT NULL DEFAULT 'Simulación sin validez fiscal' CHECK(provenance='Simulación sin validez fiscal')
);
CREATE FUNCTION sgci.mark_fiscal_fixture() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  INSERT INTO sgci.fiscal_sources(sale_id) VALUES(NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER fiscal_fixture AFTER INSERT ON sgci.sales FOR EACH ROW EXECUTE FUNCTION sgci.mark_fiscal_fixture();

CREATE FUNCTION sgci.fiscal_guard() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF current_database()<>'sgci_fiscal_local_test' OR session_user<>'sgci_fiscal_runtime'
     OR current_setting('sgci.restore_quarantine',true)='on' THEN
    RAISE EXCEPTION USING ERRCODE='P2003',MESSAGE='Instalación fiscal fuera de alcance';
  END IF;
END $$;

CREATE TABLE sgci.fiscal_issuer (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  identity text NOT NULL CHECK(identity ~ '^ENS-[A-Z0-9]{1,24}$')
);
INSERT INTO sgci.fiscal_issuer(name,identity) VALUES('Emisor RI de ensayo','ENS-EMISOR');
CREATE TABLE sgci.fiscal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES sgci.fiscal_sources(sale_id),
  revision_id uuid NOT NULL,
  original_id uuid REFERENCES sgci.fiscal_documents(id),
  previous_id uuid UNIQUE REFERENCES sgci.fiscal_documents(id),
  kind text NOT NULL CHECK(kind IN ('FACTURA','NC')),
  class text NOT NULL CHECK(class IN ('A','B')),
  number bigint GENERATED ALWAYS AS IDENTITY,
  actor uuid NOT NULL REFERENCES sgci.users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  snapshot jsonb NOT NULL,
  state text NOT NULL DEFAULT 'PENDIENTE' CHECK(state IN ('PENDIENTE','AUTORIZADO','RECHAZADO')),
  result_at timestamptz,
  provenance text NOT NULL DEFAULT 'Simulación sin validez fiscal' CHECK(provenance='Simulación sin validez fiscal'),
  FOREIGN KEY(sale_id,revision_id) REFERENCES sgci.sale_revisions(sale_id,id),
  CHECK((kind='NC')=(original_id IS NOT NULL)),
  CHECK((state='PENDIENTE')=(result_at IS NULL)),
  UNIQUE(number)
);
CREATE UNIQUE INDEX fiscal_active_document ON sgci.fiscal_documents(sale_id,kind) WHERE state<>'RECHAZADO';
CREATE FUNCTION sgci.set_fiscal_issuer(actor uuid,issuer_name text,identity_code text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sgci.fiscal_guard();
  IF NOT EXISTS(SELECT FROM sgci.users WHERE id=actor AND active AND role='ADMINISTRADOR') THEN
    RAISE EXCEPTION USING ERRCODE='P2003',MESSAGE='Administrador requerido';
  END IF;
  UPDATE sgci.fiscal_issuer SET name=issuer_name,identity=identity_code;
END $$;
REVOKE ALL ON FUNCTION sgci.set_fiscal_issuer(uuid,text,text),sgci.mark_fiscal_fixture(),sgci.fiscal_guard(),sgci.fiscal_amounts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sgci.set_fiscal_issuer(uuid,text,text),sgci.fiscal_guard() TO sgci_fiscal_runtime;
GRANT SELECT ON sgci.fiscal_issuer,sgci.fiscal_documents TO sgci_fiscal_runtime;
