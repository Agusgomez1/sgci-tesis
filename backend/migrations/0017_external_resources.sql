-- Commercial occupancy is independent of worker leases, browser sessions and local timers.
CREATE TABLE sgci.external_occupancy (
  provider text NOT NULL, account_id text NOT NULL, environment text NOT NULL,
  channel text NOT NULL, resource_id text NOT NULL,
  order_id uuid NOT NULL UNIQUE REFERENCES sgci.external_orders(id),
  acquired_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(provider,account_id,environment,channel,resource_id)
);
CREATE TABLE sgci.external_dispatch (
  order_id uuid PRIMARY KEY REFERENCES sgci.external_orders(id),
  attempted_at timestamptz(3),
  attempt_id uuid UNIQUE,
  last_checked_at timestamptz(3),
  CHECK ((attempted_at IS NULL)=(attempt_id IS NULL))
);

-- Only authenticated, correlated provider queries may populate this boundary (T87).
-- No raw headers, bodies, credentials or card data. Runtime has no INSERT/UPDATE/DELETE grants.
CREATE TABLE sgci.external_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES sgci.external_orders(id),
  external_id text NOT NULL CHECK (external_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  outcome text NOT NULL CHECK (outcome IN ('PENDING','APPROVED','REJECTED','CANCELLED','EXPIRED','REVIEW','CANCEL_REQUESTED')),
  resource_available boolean NOT NULL,
  checked_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(order_id,fingerprint)
);
CREATE FUNCTION sgci.keep_external_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Evidencia conservada'; END;
$$;
CREATE TRIGGER external_check_history BEFORE UPDATE OR DELETE ON sgci.external_checks
  FOR EACH ROW EXECUTE FUNCTION sgci.keep_external_check();

CREATE FUNCTION sgci.occupy_external_resource() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO sgci.external_occupancy(provider,account_id,environment,channel,resource_id,order_id)
    VALUES(NEW.provider,NEW.account_id,NEW.environment,NEW.channel,NEW.resource_id,NEW.id);
  INSERT INTO sgci.external_dispatch(order_id) VALUES(NEW.id);
  RETURN NEW;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Recurso ocupado por otra operación';
END;
$$;
CREATE TRIGGER occupy_external_order AFTER INSERT ON sgci.external_orders
  FOR EACH ROW EXECUTE FUNCTION sgci.occupy_external_resource();
-- Fail closed if an intermediate installation contains incompatible occupants: never choose one silently.
INSERT INTO sgci.external_occupancy(provider,account_id,environment,channel,resource_id,order_id)
  SELECT provider,account_id,environment,channel,resource_id,id FROM sgci.external_orders;
INSERT INTO sgci.external_dispatch(order_id) SELECT id FROM sgci.external_orders;

CREATE FUNCTION sgci.claim_external_dispatch(actor_id uuid, target uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale sgci.sales%ROWTYPE; operation sgci.external_orders%ROWTYPE; attempt uuid;
BEGIN
  PERFORM id FROM sgci.users WHERE id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  SELECT * INTO operation FROM sgci.external_orders WHERE id=target;
  SELECT s.* INTO sale FROM sgci.sales s JOIN sgci.payments p ON p.sale_id=s.id
    WHERE p.id=operation.payment_id AND s.responsible_id=actor_id FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Operación no disponible'; END IF;
  IF sale.state<>'PENDIENTE' OR NOT EXISTS(SELECT 1 FROM sgci.external_occupancy WHERE order_id=target) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Operación no disponible';
  END IF;
  -- Persist uncertainty BEFORE calling the provider, once only. A crash here requires reconciliation.
  UPDATE sgci.external_dispatch SET attempted_at=clock_timestamp(),attempt_id=gen_random_uuid()
    WHERE order_id=target AND attempted_at IS NULL RETURNING attempt_id INTO attempt;
  RETURN attempt;
END;
$$;
REVOKE ALL ON FUNCTION sgci.claim_external_dispatch(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION sgci.release_external_resource(target uuid, evidence uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM sgci.external_checks c JOIN sgci.external_orders o ON o.id=c.order_id
    WHERE c.id=evidence AND c.order_id=target AND c.external_id=o.external_id AND c.resource_available
      AND c.outcome IN ('APPROVED','REJECTED','CANCELLED','EXPIRED')) THEN
    RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Liberación sin evidencia verificable';
  END IF;
  -- Exact current occupant, never the resource name alone. Old evidence cannot remove its successor.
  DELETE FROM sgci.external_occupancy WHERE order_id=target;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION sgci.release_external_resource(uuid,uuid) FROM PUBLIC;
