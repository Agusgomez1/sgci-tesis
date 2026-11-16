CREATE TABLE sgci.expenses (
  id uuid PRIMARY KEY,
  spent_on date NOT NULL CHECK (spent_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  concept text NOT NULL CHECK (length(btrim(concept)) BETWEEN 1 AND 500 AND concept !~ '[[:cntrl:]]'),
  amount sgci.ars_amount NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'ARS' CHECK (currency = 'ARS'),
  responsible_id uuid NOT NULL REFERENCES sgci.users(id),
  username text NOT NULL,
  display_name text NOT NULL,
  registered_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  voided_at timestamptz(3),
  voided_by uuid REFERENCES sgci.users(id),
  voided_username text,
  voided_display_name text,
  CONSTRAINT expenses_void_complete CHECK (
    (voided_at IS NULL AND voided_by IS NULL AND voided_username IS NULL AND voided_display_name IS NULL) OR
    (voided_at IS NOT NULL AND voided_by IS NOT NULL AND voided_username IS NOT NULL AND voided_display_name IS NOT NULL))
);
CREATE INDEX expenses_date_page ON sgci.expenses (spent_on DESC, id DESC);
CREATE INDEX expenses_state_date_page ON sgci.expenses ((voided_at IS NULL), spent_on DESC, id DESC);

CREATE FUNCTION sgci.protect_expense_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor sgci.users%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='P2301', MESSAGE='Gasto histórico inmutable'; END IF;
  IF TG_OP='INSERT' THEN
    SELECT * INTO actor FROM sgci.users WHERE id=NEW.responsible_id AND active AND role='ADMINISTRADOR' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
    IF NEW.voided_at IS NOT NULL OR NEW.voided_by IS NOT NULL OR NEW.voided_username IS NOT NULL OR NEW.voided_display_name IS NOT NULL OR
        (NEW.username,NEW.display_name) IS DISTINCT FROM (actor.username,actor.display_name) THEN
      RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Datos de gasto inválidos';
    END IF;
  ELSE
    IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL OR
        (NEW.id,NEW.spent_on,NEW.concept,NEW.amount,NEW.currency,NEW.responsible_id,NEW.username,NEW.display_name,NEW.registered_at)
        IS DISTINCT FROM (OLD.id,OLD.spent_on,OLD.concept,OLD.amount,OLD.currency,OLD.responsible_id,OLD.username,OLD.display_name,OLD.registered_at) THEN
      RAISE EXCEPTION USING ERRCODE='P2301', MESSAGE='Gasto histórico inmutable';
    END IF;
    SELECT * INTO actor FROM sgci.users WHERE id=NEW.voided_by AND active AND role='ADMINISTRADOR' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
    IF (NEW.voided_username,NEW.voided_display_name) IS DISTINCT FROM (actor.username,actor.display_name) THEN
      RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Responsable de baja inválido';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER expenses_history BEFORE INSERT OR UPDATE OR DELETE ON sgci.expenses
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_expense_history();

-- The client retains one UUID per submission, including when the response is lost.
CREATE FUNCTION sgci.record_expense(actor_id uuid, expense_id uuid, spent_on date, concept text, amount numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor sgci.users%ROWTYPE; existing sgci.expenses%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active AND role='ADMINISTRADOR' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  IF expense_id IS NULL OR spent_on IS NULL OR spent_on NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' OR
      concept IS NULL OR length(btrim(concept)) NOT BETWEEN 1 AND 500 OR concept ~ '[[:cntrl:]]' OR
      amount IS NULL OR amount<=0 OR amount IN ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric) OR scale(amount)>2 THEN
    RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Datos de gasto inválidos';
  END IF;
  INSERT INTO sgci.expenses(id,spent_on,concept,amount,responsible_id,username,display_name)
    VALUES(expense_id,spent_on,btrim(concept),amount,actor.id,actor.username,actor.display_name)
    ON CONFLICT(id) DO NOTHING;
  SELECT * INTO existing FROM sgci.expenses WHERE id=expense_id FOR UPDATE;
  IF (existing.responsible_id,existing.spent_on,existing.concept,existing.amount)
      IS DISTINCT FROM (actor.id,spent_on,btrim(concept),amount) THEN
    RAISE EXCEPTION USING ERRCODE='P2301', MESSAGE='Identidad de gasto utilizada con otros datos';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION sgci.record_expense(uuid,uuid,date,text,numeric) FROM PUBLIC;

CREATE FUNCTION sgci.void_expense(actor_id uuid, expense_id uuid, confirmed boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor sgci.users%ROWTYPE; existing sgci.expenses%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active AND role='ADMINISTRADOR' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  IF confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Confirmación de baja requerida'; END IF;
  SELECT * INTO existing FROM sgci.expenses WHERE id=expense_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2004', MESSAGE='Gasto no disponible'; END IF;
  IF existing.voided_at IS NOT NULL THEN RETURN; END IF;
  UPDATE sgci.expenses SET voided_at=clock_timestamp(),voided_by=actor.id,
    voided_username=actor.username,voided_display_name=actor.display_name WHERE id=expense_id;
END;
$$;
REVOKE ALL ON FUNCTION sgci.void_expense(uuid,uuid,boolean) FROM PUBLIC;
