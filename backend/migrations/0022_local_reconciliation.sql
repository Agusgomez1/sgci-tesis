-- Additive preparation only. No grants to the commercial runtime.
CREATE TABLE sgci.external_reconciliation (
 order_id uuid PRIMARY KEY REFERENCES sgci.external_orders(id),
 first_check_id uuid NOT NULL REFERENCES sgci.external_checks(id),
 started_at timestamptz NOT NULL, deadline timestamptz NOT NULL, next_at timestamptz NOT NULL,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 6),
 extraordinary_attempts integer NOT NULL DEFAULT 0 CHECK(extraordinary_attempts>=0),
 state text NOT NULL DEFAULT 'READY' CHECK(state IN ('READY','SUSPENDED','FINISHED')),
 reason text CHECK(reason IN ('INVALID','RETRY_AFTER','LATE_APPROVAL','BUDGET','HORIZON','RESOLVED','CONTRADICTION')),
 CHECK(deadline=started_at+interval '24 hours')
);
-- Historical evidence anchors the horizon; installation must not start it anew.
INSERT INTO sgci.external_reconciliation(order_id,first_check_id,started_at,deadline,next_at)
 SELECT DISTINCT ON(order_id) order_id,id,checked_at,checked_at+interval '24 hours',checked_at+interval '1 minute'
 FROM sgci.external_checks WHERE outcome IN ('CANCELLED','EXPIRED') ORDER BY order_id,checked_at,id;
CREATE FUNCTION sgci.protect_reconciliation_budget() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Seguimiento histórico inmutable'; END IF;
 IF (NEW.order_id,NEW.first_check_id,NEW.started_at,NEW.deadline) IS DISTINCT FROM
    (OLD.order_id,OLD.first_check_id,OLD.started_at,OLD.deadline) OR NEW.attempts<OLD.attempts OR
    NEW.extraordinary_attempts<OLD.extraordinary_attempts OR NEW.next_at<OLD.next_at THEN
   RAISE EXCEPTION 'Presupuesto o identidad de conciliación inmutable';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER reconciliation_history BEFORE UPDATE OR DELETE ON sgci.external_reconciliation
 FOR EACH ROW EXECUTE FUNCTION sgci.protect_reconciliation_budget();
ALTER TABLE sgci.external_command_attempts
 ADD COLUMN query_budget text CHECK(query_budget IN ('ACTIVE','RECONCILIATION','EXTRAORDINARY')),
 ADD COLUMN query_purpose text CHECK(query_purpose IN ('STATUS','REFUND')),
 ADD COLUMN request_id uuid UNIQUE,
 ADD COLUMN actor_id uuid REFERENCES sgci.users(id);
CREATE TABLE sgci.external_refund_evidence (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES sgci.external_incidents(order_id),
 incident_check_id uuid NOT NULL REFERENCES sgci.external_checks(id),
 command_id uuid NOT NULL UNIQUE REFERENCES sgci.external_command_attempts(id),
 remote_payment_id text NOT NULL, refund_id text NOT NULL,
 amount sgci.ars_amount NOT NULL CHECK(amount>0), currency text NOT NULL CHECK(currency='ARS'),
 checked_at timestamptz NOT NULL, UNIQUE(order_id,refund_id)
);
CREATE TRIGGER refund_evidence_history BEFORE UPDATE OR DELETE ON sgci.external_refund_evidence
 FOR EACH ROW EXECUTE FUNCTION sgci.keep_external_check();
CREATE TABLE sgci.external_incident_resolutions (
 order_id uuid PRIMARY KEY REFERENCES sgci.external_incidents(order_id),
 incident_check_id uuid NOT NULL REFERENCES sgci.external_checks(id),
 refund_evidence_id uuid NOT NULL UNIQUE REFERENCES sgci.external_refund_evidence(id),
 actor_id uuid NOT NULL REFERENCES sgci.users(id), resolved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 kind text NOT NULL DEFAULT 'EXTERNAL_TOTAL_REFUND' CHECK(kind='EXTERNAL_TOTAL_REFUND')
);
CREATE TRIGGER incident_resolution_history BEFORE UPDATE OR DELETE ON sgci.external_incident_resolutions
 FOR EACH ROW EXECUTE FUNCTION sgci.keep_external_check();
CREATE FUNCTION sgci.resolve_late_approval(actor uuid,target uuid,proof uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE receipt sgci.external_refund_evidence%ROWTYPE; prior sgci.external_incident_resolutions%ROWTYPE;
BEGIN
 PERFORM id FROM sgci.users WHERE id=actor AND active AND role='ADMINISTRADOR' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003',MESSAGE='Acceso no autorizado'; END IF;
 PERFORM order_id FROM sgci.external_adapter_state WHERE order_id=target FOR UPDATE;
 IF EXISTS(SELECT 1 FROM sgci.external_adapter_state WHERE order_id=target AND lease_token IS NOT NULL) OR
    EXISTS(SELECT 1 FROM sgci.external_orders o JOIN sgci.external_poll_accounts a ON a.account_id=o.account_id AND a.environment=o.environment WHERE o.id=target AND a.blocked) OR
    EXISTS(SELECT 1 FROM sgci.external_reconciliation WHERE order_id=target AND reason IN ('INVALID','RETRY_AFTER','CONTRADICTION')) OR
    EXISTS(SELECT 1 FROM sgci.external_poll_schedule WHERE order_id=target AND reason IN ('INVALID','RETRY_AFTER','NO_ID')) THEN
   RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Resolución bloqueada';
 END IF;
 PERFORM order_id FROM sgci.external_incidents WHERE order_id=target FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Incidencia no disponible'; END IF;
 SELECT e.* INTO receipt FROM sgci.external_refund_evidence e
 JOIN sgci.external_incidents i ON i.order_id=e.order_id AND i.check_id=e.incident_check_id
 JOIN sgci.external_orders o ON o.id=e.order_id JOIN sgci.payments p ON p.id=o.payment_id
 JOIN sgci.external_adapter_state a ON a.order_id=o.id
 JOIN sgci.external_command_attempts c ON c.id=e.command_id
 WHERE e.id=proof AND e.order_id=target AND e.amount=p.amount AND e.currency=p.currency
 AND e.remote_payment_id=a.remote_payment_id AND c.order_id=target AND c.result='VERIFIED' AND c.query_purpose='REFUND'
 AND c.query_budget IN ('RECONCILIATION','EXTRAORDINARY');
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Reintegro total no acreditado'; END IF;
 SELECT * INTO prior FROM sgci.external_incident_resolutions WHERE order_id=target;
 IF FOUND THEN
   IF prior.refund_evidence_id<>proof THEN RAISE EXCEPTION USING ERRCODE='P2102',MESSAGE='Resolución diferente'; END IF;
   RETURN;
 END IF;
 INSERT INTO sgci.external_incident_resolutions(order_id,incident_check_id,refund_evidence_id,actor_id)
 VALUES(target,receipt.incident_check_id,proof,actor);
 UPDATE sgci.external_reconciliation SET state='FINISHED',reason='RESOLVED' WHERE order_id=target;
 -- No change to the original sale, payment, stock, occupancy or incident.
END;
$$;
REVOKE ALL ON sgci.external_reconciliation,sgci.external_refund_evidence,sgci.external_incident_resolutions FROM PUBLIC;
REVOKE ALL ON FUNCTION sgci.resolve_late_approval(uuid,uuid,uuid) FROM PUBLIC;
