-- In each installation the closure references only documents of that installation.
CREATE TABLE sgci.fiscal_annulments (
 sale_id uuid PRIMARY KEY REFERENCES sgci.assisted_sales,
 invoice_id uuid NOT NULL UNIQUE REFERENCES sgci.assisted_documents,
 credit_id uuid NOT NULL UNIQUE REFERENCES sgci.assisted_documents,
 refund_id uuid NOT NULL UNIQUE REFERENCES sgci.refunds,
 actor uuid NOT NULL REFERENCES sgci.users,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION sgci.assisted_annul(actor_id uuid,target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales; invoice sgci.assisted_documents; note sgci.assisted_documents; refund sgci.refunds;
BEGIN
 PERFORM sgci.assisted_actor(actor_id);
 SELECT * INTO STRICT sale FROM sgci.sales WHERE id=target FOR UPDATE;
 IF sale.state='ANULADA' AND EXISTS(SELECT FROM sgci.fiscal_annulments WHERE sale_id=target) THEN RETURN; END IF;
 SELECT * INTO invoice FROM sgci.assisted_documents WHERE sale_id=target AND kind='FACTURA' ORDER BY seq DESC LIMIT 1;
 SELECT * INTO note FROM sgci.assisted_documents WHERE sale_id=target AND kind='NC' ORDER BY seq DESC LIMIT 1;
 SELECT r.* INTO refund FROM sgci.refunds r JOIN sgci.payments p ON p.id=r.payment_id
 WHERE r.sale_id=target AND p.sale_id=target AND r.returned AND p.state='APROBADO' AND p.revision_id=sale.current_revision_id
 AND (r.amount,r.currency,r.method)=(p.amount,p.currency,p.method) AND r.amount=invoice.amount;
 IF sale.state<>'CONFIRMADA' OR refund.id IS NULL OR note.id IS NULL OR invoice.id IS NULL
 OR note.original_id IS DISTINCT FROM invoice.id OR note.snapshot IS DISTINCT FROM invoice.snapshot
 OR invoice.snapshot->>'revision' IS DISTINCT FROM sale.current_revision_id::text OR note.amount<>invoice.amount
 OR note.training<>invoice.training THEN RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Regularización fiscal y monetaria incompleta'; END IF;
 INSERT INTO sgci.fiscal_annulments(sale_id,invoice_id,credit_id,refund_id,actor) VALUES(target,invoice.id,note.id,refund.id,actor_id);
 PERFORM sgci.restore_annulled_stock(actor_id,target,sale.current_revision_id,
 CASE WHEN note.training THEN 'Ensayo de gestión asistida sin validez fiscal' ELSE 'Anulación con NC externa registrada' END);
END $$;
REVOKE ALL ON FUNCTION sgci.assisted_annul(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sgci.assisted_annul(uuid,uuid) TO :"app_role";
