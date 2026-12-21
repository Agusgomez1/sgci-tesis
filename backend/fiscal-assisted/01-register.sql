-- Installed explicitly by the database owner for assisted fiscal management.
-- The rehearsal installer marks an isolated database before granting these privileges.
DO $$ BEGIN
 IF to_regclass('sgci.fiscal_sources') IS NOT NULL OR to_regclass('sgci.fiscal_simulated_results') IS NOT NULL THEN
   RAISE EXCEPTION 'Instalación de simulación incompatible';
 END IF;
END $$;
CREATE TABLE sgci.assisted_issuer (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
 identity text NOT NULL CHECK(identity ~ '^[0-9]{11}$')
);
CREATE TABLE sgci.assisted_sales (
 sale_id uuid PRIMARY KEY REFERENCES sgci.sales,
 revision_id uuid NOT NULL,
 issuer jsonb NOT NULL,
 recipient jsonb,
 FOREIGN KEY(sale_id,revision_id) REFERENCES sgci.sale_revisions(sale_id,id)
);
CREATE FUNCTION sgci.snapshot_assisted_sale() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO sgci.assisted_sales(sale_id,revision_id,issuer)
 SELECT NEW.id,NEW.current_revision_id,jsonb_build_object('name',name,'identity',identity,'condition','RI')
 FROM sgci.assisted_issuer;
 RETURN NEW;
END $$;
CREATE TRIGGER assisted_confirmed AFTER UPDATE OF state ON sgci.sales FOR EACH ROW
 WHEN(NEW.state='CONFIRMADA' AND OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION sgci.snapshot_assisted_sale();

CREATE TABLE sgci.assisted_identities (
 issuer text NOT NULL, kind text NOT NULL CHECK(kind IN ('FACTURA','NC')), class text NOT NULL CHECK(class IN ('A','B')),
 point integer NOT NULL CHECK(point BETWEEN 1 AND 99999), number integer NOT NULL CHECK(number BETWEEN 1 AND 99999999),
 sale_id uuid NOT NULL REFERENCES sgci.assisted_sales,
 PRIMARY KEY(issuer,kind,class,point,number)
);
CREATE TABLE sgci.assisted_documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 sale_id uuid NOT NULL REFERENCES sgci.assisted_sales, kind text NOT NULL CHECK(kind IN ('FACTURA','NC')),
 class text NOT NULL CHECK(class IN ('A','B')), point integer NOT NULL, number integer NOT NULL,
 issued_on date NOT NULL, cae text, amount numeric(18,2) NOT NULL CHECK(amount>0),
 original_id uuid REFERENCES sgci.assisted_documents, previous_id uuid UNIQUE REFERENCES sgci.assisted_documents,
 reason text, actor uuid NOT NULL REFERENCES sgci.users, registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 snapshot jsonb NOT NULL,
 training boolean NOT NULL DEFAULT false,
 CHECK ((training AND cae IS NULL) OR (NOT training AND cae IS NOT NULL AND cae ~ '^[0-9]{14}$')),
 CHECK ((kind='NC')=(original_id IS NOT NULL)),
 CHECK ((previous_id IS NULL AND reason IS NULL) OR (previous_id IS NOT NULL AND length(trim(reason)) BETWEEN 1 AND 300 AND reason IS NOT NULL))
);
CREATE UNIQUE INDEX assisted_first_document ON sgci.assisted_documents(sale_id,kind) WHERE previous_id IS NULL;
CREATE INDEX assisted_sale_history ON sgci.assisted_documents(sale_id,kind,seq DESC);
CREATE TRIGGER assisted_immutable BEFORE UPDATE OR DELETE ON sgci.assisted_documents
 FOR EACH ROW EXECUTE FUNCTION sgci.keep_external_check();
REVOKE ALL ON FUNCTION sgci.snapshot_assisted_sale() FROM PUBLIC;

CREATE TABLE sgci.assisted_installation (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 training boolean NOT NULL
);
-- The installing owner chooses provenance; an omitted/unknown value fails closed.
INSERT INTO sgci.assisted_installation(training) VALUES (
 CASE :'assisted_origin' WHEN 'ENSAYO' THEN true WHEN 'EXTERNO' THEN false END
);

CREATE FUNCTION sgci.assisted_actor(actor_id uuid,target uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF current_setting('sgci.restore_quarantine',true)='on' OR to_regclass('sgci.fiscal_sources') IS NOT NULL OR NOT EXISTS(
 SELECT FROM sgci.users u WHERE u.id=actor_id AND u.active AND (u.role='ADMINISTRADOR' OR
 (target IS NOT NULL AND EXISTS(SELECT FROM sgci.sales s WHERE s.id=target AND s.responsible_id=u.id)))) THEN
   RAISE EXCEPTION USING ERRCODE='P2003',MESSAGE='Gestión fiscal no autorizada';
 END IF;
END $$;
CREATE FUNCTION sgci.assisted_set_issuer(actor_id uuid,party_name text,party_identity text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM sgci.assisted_actor(actor_id);
 INSERT INTO sgci.assisted_issuer(name,identity) VALUES(party_name,party_identity)
 ON CONFLICT(singleton) DO UPDATE SET name=excluded.name,identity=excluded.identity;
END $$;

CREATE FUNCTION sgci.assisted_set_recipient(actor_id uuid,target uuid,party jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM sgci.assisted_actor(actor_id,target);
 PERFORM FROM sgci.sales WHERE id=target AND state='CONFIRMADA' FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT FROM sgci.assisted_documents WHERE sale_id=target) THEN
  RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Venta o receptor fijado';
 END IF;
 IF (jsonb_typeof(party)='object' AND length(trim(party->>'name')) BETWEEN 1 AND 100 AND
    ((party->>'condition'='RI' AND party->>'identity' ~ '^[0-9]{11}$') OR
     (party->>'condition'='CF' AND party->>'identity' ~ '^([0-9]{7,8}|[0-9]{11})$'))) IS NOT TRUE THEN
  RAISE EXCEPTION USING ERRCODE='P2001',MESSAGE='Datos del receptor incompatibles';
 END IF;
 UPDATE sgci.assisted_sales SET recipient=party WHERE sale_id=target;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Falta el emisor histórico'; END IF;
END $$;

CREATE FUNCTION sgci.assisted_register(actor_id uuid,target uuid,doc_kind text,doc_class text,
 pos integer,num integer,issued date,auth_code text,gross numeric,emitter text,buyer text,revision uuid,
 original uuid,previous uuid,why text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales; parties sgci.assisted_sales; prior sgci.assisted_documents;
 invoice sgci.assisted_documents; amounts jsonb; saved uuid; synthetic boolean; owner_sale uuid;
BEGIN
 PERFORM sgci.assisted_actor(actor_id);
 SELECT * INTO sale FROM sgci.sales WHERE id=target FOR UPDATE;
 SELECT * INTO parties FROM sgci.assisted_sales WHERE sale_id=target;
 SELECT training INTO STRICT synthetic FROM sgci.assisted_installation;
 IF (sale.state IN ('CONFIRMADA','ANULADA') AND sale.current_revision_id=revision AND parties.revision_id=revision
 AND doc_kind IN ('FACTURA','NC') AND emitter=parties.issuer->>'identity' AND buyer=parties.recipient->>'identity'
 AND doc_class=CASE parties.recipient->>'condition' WHEN 'RI' THEN 'A' WHEN 'CF' THEN 'B' END
 AND pos BETWEEN 1 AND 99999 AND num BETWEEN 1 AND 99999999 AND gross>0 AND gross=round(gross,2)
 AND issued BETWEEN (sale.confirmed_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date AND
 (clock_timestamp() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
 AND ((synthetic AND auth_code IS NULL) OR (NOT synthetic AND auth_code ~ '^[0-9]{14}$'))
 AND ((previous IS NULL AND why IS NULL) OR (previous IS NOT NULL AND length(trim(why)) BETWEEN 1 AND 300))
 ) IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='P2001',MESSAGE='Comprobante incompatible con la venta'; END IF;
 SELECT * INTO prior FROM sgci.assisted_documents WHERE sale_id=target AND kind=doc_kind ORDER BY seq DESC LIMIT 1;
 IF prior.id IS NOT NULL AND (prior.class,prior.point,prior.number,prior.issued_on,prior.cae,prior.amount,prior.original_id,prior.previous_id,prior.reason)
 IS NOT DISTINCT FROM (doc_class,pos,num,issued,auth_code,gross,original,previous,why) THEN RETURN prior.id; END IF;
 IF sale.state<>'CONFIRMADA' OR previous IS DISTINCT FROM prior.id THEN
  RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Registro vigente diferente o anulación cerrada';
 END IF;
 SELECT * INTO invoice FROM sgci.assisted_documents WHERE sale_id=target AND kind='FACTURA' ORDER BY seq DESC LIMIT 1;
 IF doc_kind='NC' THEN
  IF invoice.id IS NULL OR invoice.id IS DISTINCT FROM original OR issued<invoice.issued_on THEN
   RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Factura original incompatible';
  END IF;
  amounts=invoice.snapshot->'amounts';
 ELSE
  IF original IS NOT NULL OR EXISTS(SELECT FROM sgci.assisted_documents WHERE sale_id=target AND kind='NC') THEN
   RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Factura vinculada a una NC';
  END IF;
  amounts=sgci.fiscal_amounts(revision);
 END IF;
 IF (amounts->>'gross')::numeric IS DISTINCT FROM gross THEN RAISE EXCEPTION USING ERRCODE='P2001',MESSAGE='Importe diferente del total comercial'; END IF;
 INSERT INTO sgci.assisted_identities VALUES(emitter,doc_kind,doc_class,pos,num,target) ON CONFLICT DO NOTHING;
 SELECT sale_id INTO STRICT owner_sale FROM sgci.assisted_identities WHERE issuer=emitter AND kind=doc_kind AND class=doc_class AND point=pos AND number=num;
 IF owner_sale<>target THEN RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Identidad fiscal registrada en otra venta'; END IF;
 INSERT INTO sgci.assisted_documents(sale_id,kind,class,point,number,issued_on,cae,amount,original_id,previous_id,reason,actor,snapshot,training)
 VALUES(target,doc_kind,doc_class,pos,num,issued,auth_code,gross,original,previous,why,actor_id,
 jsonb_build_object('issuer',parties.issuer,'recipient',parties.recipient,'revision',revision,'amounts',amounts),synthetic) RETURNING id INTO saved;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION sgci.assisted_actor(uuid,uuid),sgci.assisted_set_issuer(uuid,text,text),sgci.assisted_set_recipient(uuid,uuid,jsonb),sgci.assisted_register(uuid,uuid,text,text,integer,integer,date,text,numeric,text,text,uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sgci.assisted_set_issuer(uuid,text,text),sgci.assisted_set_recipient(uuid,uuid,jsonb),sgci.assisted_register(uuid,uuid,text,text,integer,integer,date,text,numeric,text,text,uuid,uuid,uuid,text),sgci.fiscal_amounts(uuid) TO :"app_role";
GRANT SELECT ON sgci.assisted_installation,sgci.assisted_issuer,sgci.assisted_sales,sgci.assisted_documents TO :"app_role";
