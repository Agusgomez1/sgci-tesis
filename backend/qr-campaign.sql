-- Installed by the owner exclusively in the isolated QR profile.
CREATE TABLE IF NOT EXISTS sgci.qr_campaigns (
  id uuid PRIMARY KEY,
  manifest jsonb NOT NULL,
  period tstzrange NOT NULL,
  EXCLUDE USING gist (period WITH &&),
  CHECK ((id=(manifest->>'campaignId')::uuid) IS TRUE),
  CHECK (manifest ?& ARRAY['campaignId','maxOrders','maxTotalAmount','accountId','applicationId','resourceId','authorizedFrom','authorizedUntil']),
  CHECK ((jsonb_typeof(manifest->'maxOrders')='number' AND (manifest->>'maxOrders') ~ '^[1-9][0-9]{0,3}$'
    AND (manifest->>'maxOrders')::int BETWEEN 1 AND 1000 AND jsonb_typeof(manifest->'maxTotalAmount')='string'
    AND (manifest->>'maxTotalAmount') ~ '^(0|[1-9][0-9]{0,9})[.][0-9]{2}$' AND (manifest->>'maxTotalAmount')::numeric > 0) IS TRUE),
  CHECK (NOT lower_inf(period) AND NOT upper_inf(period)),
  CHECK ((manifest->>'authorizedUntil')::timestamptz > (manifest->>'authorizedFrom')::timestamptz
    AND (manifest->>'authorizedUntil')::timestamptz <= (manifest->>'authorizedFrom')::timestamptz + interval '1 hour')
);
-- One seller/cash register per isolated installation; simultaneous windows cannot multiply its quota.
CREATE OR REPLACE FUNCTION sgci.bind_qr_window() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.period := tstzrange((NEW.manifest->>'authorizedFrom')::timestamptz,(NEW.manifest->>'authorizedUntil')::timestamptz,'[)');
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER qr_window BEFORE INSERT OR UPDATE ON sgci.qr_campaigns
  FOR EACH ROW EXECUTE FUNCTION sgci.bind_qr_window();
CREATE OR REPLACE TRIGGER qr_campaign_history BEFORE UPDATE OR DELETE ON sgci.qr_campaigns
  FOR EACH ROW EXECUTE FUNCTION sgci.keep_external_check();
CREATE TABLE IF NOT EXISTS sgci.qr_campaign_orders (
  order_id uuid PRIMARY KEY REFERENCES sgci.external_orders(id),
  campaign_id uuid NOT NULL REFERENCES sgci.qr_campaigns(id),
  amount numeric NOT NULL CHECK (amount>0)
);
CREATE OR REPLACE TRIGGER qr_reservation_history BEFORE UPDATE OR DELETE ON sgci.qr_campaign_orders
  FOR EACH ROW EXECUTE FUNCTION sgci.keep_external_check();
CREATE INDEX IF NOT EXISTS qr_campaign_spending ON sgci.qr_campaign_orders(campaign_id);

CREATE OR REPLACE FUNCTION sgci.start_qr_campaign_payment(actor uuid, sale uuid, revision uuid, campaign uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g jsonb; operation uuid; charge numeric; used numeric; orders bigint;
BEGIN
  SELECT manifest INTO STRICT g FROM sgci.qr_campaigns WHERE id=campaign FOR UPDATE;
  IF clock_timestamp() < (g->>'authorizedFrom')::timestamptz OR clock_timestamp() >= (g->>'authorizedUntil')::timestamptz THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Autorización QR vencida';
  END IF;
  PERFORM id FROM sgci.sales WHERE id=sale AND responsible_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Venta no disponible'; END IF;
  IF EXISTS (SELECT 1 FROM sgci.payments p WHERE p.sale_id=sale) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='La venta ya tiene un cobro';
  END IF;
  operation := sgci.start_external_payment(actor,sale,revision,'QR',g->>'accountId',g->>'applicationId','test',g->>'resourceId',NULL);
  SELECT p.amount INTO STRICT charge FROM sgci.external_orders o JOIN sgci.payments p ON p.id=o.payment_id WHERE o.id=operation;
  SELECT count(*),coalesce(sum(amount),0) INTO orders,used FROM sgci.qr_campaign_orders WHERE campaign_id=campaign;
  IF clock_timestamp() >= (g->>'authorizedUntil')::timestamptz OR
     orders >= (g->>'maxOrders')::int OR used+charge > (g->>'maxTotalAmount')::numeric THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Presupuesto QR insuficiente';
  END IF;
  INSERT INTO sgci.qr_campaign_orders VALUES(operation,campaign,charge);
  RETURN operation;
END $$;
REVOKE ALL ON FUNCTION sgci.start_qr_campaign_payment(uuid,uuid,uuid,uuid) FROM PUBLIC;
