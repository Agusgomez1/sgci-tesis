CREATE FUNCTION sgci.reserve_fiscal_document(actor uuid,target uuid,requested_kind text,recipient jsonb,previous uuid)
RETURNS TABLE(document_id uuid,dispatch boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales; prior sgci.fiscal_documents; original sgci.fiscal_documents;
        admin boolean; payload jsonb; category text; new_id uuid;
BEGIN
  PERFORM sgci.fiscal_guard();
  SELECT * INTO STRICT sale FROM sgci.sales WHERE id=target FOR UPDATE;
  SELECT role='ADMINISTRADOR' INTO admin FROM sgci.users WHERE id=actor AND active FOR SHARE;
  IF admin IS NULL OR NOT admin AND (actor<>sale.responsible_id OR requested_kind<>'FACTURA' OR previous IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='P2003',MESSAGE='Permiso fiscal insuficiente';
  END IF;
  IF sale.state<>'CONFIRMADA' OR requested_kind IS NULL OR requested_kind NOT IN ('FACTURA','NC') THEN
    RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Solicitud fiscal incompatible';
  END IF;
  SELECT * INTO prior FROM sgci.fiscal_documents WHERE sale_id=target AND kind=requested_kind ORDER BY number DESC LIMIT 1;
  IF prior.id IS NOT NULL AND previous IS NULL THEN
    RETURN QUERY SELECT prior.id,false;
    RETURN;
  END IF;
  IF previous IS NOT NULL AND (prior.id IS DISTINCT FROM previous OR prior.state<>'RECHAZADO') THEN
    RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='La gestión anterior debe estar rechazada';
  END IF;
  IF requested_kind='NC' THEN
    SELECT * INTO original FROM sgci.fiscal_documents WHERE sale_id=target AND kind='FACTURA' AND state='AUTORIZADO';
    IF original.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Factura autorizada requerida'; END IF;
    category:=original.class;
    payload:=original.snapshot;
  ELSE
    IF jsonb_typeof(recipient) IS DISTINCT FROM 'object' OR
       NOT (recipient ?& ARRAY['name','identity','condition']) OR
       recipient-ARRAY['name','identity','condition']<>'{}'::jsonb OR
       jsonb_typeof(recipient->'name') IS DISTINCT FROM 'string' OR
       jsonb_typeof(recipient->'identity') IS DISTINCT FROM 'string' OR
       length(trim(recipient->>'name')) NOT BETWEEN 1 AND 100 OR
       (recipient->>'identity') !~ '^ENS-[A-Z0-9]{1,24}$' OR
       COALESCE(recipient->>'condition','') NOT IN ('RI','CF') THEN
      RAISE EXCEPTION USING ERRCODE='P2001',MESSAGE='Receptor de ensayo inválido';
    END IF;
    category:=CASE recipient->>'condition' WHEN 'RI' THEN 'A' ELSE 'B' END;
    SELECT jsonb_build_object('issuer',jsonb_build_object('name',name,'identity',identity,'condition','RI'),
      'recipient',recipient,'amounts',sgci.fiscal_amounts(sale.current_revision_id),'point','ENS-LOCAL') INTO STRICT payload
      FROM sgci.fiscal_issuer;
    IF (payload#>>'{amounts,gross}')::numeric IS DISTINCT FROM (SELECT amount FROM sgci.payments WHERE sale_id=target AND state='APROBADO') THEN
      RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Importe incompatible';
    END IF;
  END IF;
  INSERT INTO sgci.fiscal_documents(sale_id,revision_id,kind,class,original_id,previous_id,snapshot,actor)
    VALUES(target,sale.current_revision_id,requested_kind,category,original.id,previous,payload,actor)
    RETURNING id INTO new_id;
  RETURN QUERY SELECT new_id,true;
END $$;

-- Durable substitute. Each observed response contains the full request identity.
CREATE TABLE sgci.fiscal_simulated_results (
  document_id uuid PRIMARY KEY REFERENCES sgci.fiscal_documents(id),
  evidence jsonb NOT NULL,
  provenance text NOT NULL DEFAULT 'Simulación sin validez fiscal' CHECK(provenance='Simulación sin validez fiscal')
);
CREATE FUNCTION sgci.fiscal_simulate(idempotency_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  PERFORM sgci.fiscal_guard();
  INSERT INTO sgci.fiscal_simulated_results(document_id,evidence)
    SELECT id,jsonb_build_object('document',id,'sale',sale_id,'revision',revision_id,'class',class,'kind',kind,
      'number',number::text,'original',original_id,'snapshot',snapshot,'provenance',provenance,
      'state',CASE WHEN snapshot#>>'{recipient,identity}'='ENS-RECHAZO' OR
        (kind='NC' AND previous_id IS NULL AND snapshot#>>'{recipient,identity}'='ENS-NCRECHAZO') THEN 'RECHAZADO' ELSE 'AUTORIZADO' END)
    FROM sgci.fiscal_documents WHERE id=idempotency_id AND state='PENDIENTE'
    ON CONFLICT DO NOTHING;
  SELECT evidence INTO result FROM sgci.fiscal_simulated_results WHERE document_id=idempotency_id;
  RETURN result;
END $$;
CREATE FUNCTION sgci.apply_fiscal_result(target uuid,observation jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE doc sgci.fiscal_documents; expected jsonb;
BEGIN
  PERFORM sgci.fiscal_guard();
  SELECT * INTO STRICT doc FROM sgci.fiscal_documents WHERE id=target FOR UPDATE;
  SELECT evidence INTO expected FROM sgci.fiscal_simulated_results WHERE document_id=target;
  IF expected IS NULL OR observation IS DISTINCT FROM expected OR
     observation->>'state' NOT IN ('AUTORIZADO','RECHAZADO') OR
     observation-'state' IS DISTINCT FROM jsonb_build_object('document',doc.id,'sale',doc.sale_id,'revision',doc.revision_id,
        'class',doc.class,'kind',doc.kind,'number',doc.number::text,'original',doc.original_id,'snapshot',doc.snapshot,'provenance',doc.provenance)
     THEN RETURN false; END IF;
  IF doc.state='PENDIENTE' THEN
    UPDATE sgci.fiscal_documents SET state=observation->>'state',result_at=clock_timestamp() WHERE id=target;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION sgci.reserve_fiscal_document(uuid,uuid,text,jsonb,uuid),sgci.fiscal_simulate(uuid),sgci.apply_fiscal_result(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sgci.reserve_fiscal_document(uuid,uuid,text,jsonb,uuid),sgci.fiscal_simulate(uuid),sgci.apply_fiscal_result(uuid,jsonb) TO sgci_fiscal_runtime;
GRANT SELECT ON sgci.fiscal_simulated_results TO sgci_fiscal_runtime;
