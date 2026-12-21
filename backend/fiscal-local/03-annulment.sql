-- This overlay is installed only in the empty, marked rehearsal database.
CREATE TABLE sgci.fiscal_annulments (
  sale_id uuid PRIMARY KEY REFERENCES sgci.fiscal_sources,
  invoice_id uuid NOT NULL UNIQUE REFERENCES sgci.fiscal_documents,
  credit_id uuid NOT NULL UNIQUE REFERENCES sgci.fiscal_documents,
  refund_id uuid NOT NULL UNIQUE REFERENCES sgci.refunds,
  actor uuid NOT NULL REFERENCES sgci.users,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  provenance text NOT NULL DEFAULT 'Simulación sin validez fiscal' CHECK(provenance='Simulación sin validez fiscal')
);
GRANT SELECT ON sgci.fiscal_annulments TO sgci_fiscal_runtime;
CREATE FUNCTION sgci.annul_fiscal_sale(actor_id uuid,target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor sgci.users; sale sgci.sales; note sgci.fiscal_documents; refund sgci.refunds;
BEGIN
  PERFORM sgci.fiscal_guard();
  SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active AND role='ADMINISTRADOR' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003',MESSAGE='Administrador requerido'; END IF;
  SELECT * INTO STRICT sale FROM sgci.sales WHERE id=target FOR UPDATE;
  IF sale.state='ANULADA' AND EXISTS(SELECT FROM sgci.fiscal_annulments WHERE sale_id=target) THEN RETURN; END IF;
  SELECT n.* INTO note FROM sgci.fiscal_documents n JOIN sgci.fiscal_documents f ON f.id=n.original_id
    WHERE n.sale_id=target AND f.sale_id=target AND n.kind='NC' AND f.kind='FACTURA'
      AND n.state='AUTORIZADO' AND f.state='AUTORIZADO' AND n.class=f.class AND n.snapshot=f.snapshot
      AND n.revision_id=sale.current_revision_id AND f.revision_id=n.revision_id;
  SELECT r.* INTO refund FROM sgci.refunds r JOIN sgci.payments p ON p.id=r.payment_id
    WHERE r.sale_id=target AND p.sale_id=target AND r.returned AND p.state='APROBADO'
      AND p.revision_id=sale.current_revision_id AND (r.amount,r.currency,r.method)=(p.amount,p.currency,p.method)
      AND r.amount=(note.snapshot#>>'{amounts,gross}')::numeric;
  IF sale.state<>'CONFIRMADA' OR note.id IS NULL OR refund.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Regularización monetaria y fiscal requerida'; END IF;
  INSERT INTO sgci.fiscal_annulments(sale_id,invoice_id,credit_id,refund_id,actor) VALUES(target,note.original_id,note.id,refund.id,actor_id);
  PERFORM sgci.restore_annulled_stock(actor_id,target,sale.current_revision_id,'Simulación sin validez fiscal');
END $$;
REVOKE ALL ON FUNCTION sgci.annul_fiscal_sale(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sgci.annul_fiscal_sale(uuid,uuid) TO sgci_fiscal_runtime;
