-- No backfill. Existing expenses carry no recorded observation.
ALTER TABLE sgci.expenses ADD COLUMN observations text
  CHECK (observations IS NULL OR (
    char_length(observations) BETWEEN 1 AND 500 AND observations=btrim(observations)
    AND observations !~ U&'[\0001-\001F\007F-\009F]'));

CREATE FUNCTION sgci.keep_expense_observations() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE='P2301', MESSAGE='Gasto histórico inmutable';
END;
$$;
REVOKE ALL ON FUNCTION sgci.keep_expense_observations() FROM PUBLIC;
CREATE TRIGGER expenses_keep_observations BEFORE UPDATE ON sgci.expenses
  FOR EACH ROW WHEN (NEW.observations IS DISTINCT FROM OLD.observations)
  EXECUTE FUNCTION sgci.keep_expense_observations();

CREATE FUNCTION sgci.record_expense(actor_id uuid, expense_id uuid, spent_on date, concept text, amount numeric, notes text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor sgci.users%ROWTYPE; existing sgci.expenses%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM sgci.users WHERE id=actor_id AND active AND role='ADMINISTRADOR' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P2003', MESSAGE='Acceso no autorizado'; END IF;
  IF expense_id IS NULL OR spent_on IS NULL OR spent_on NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' OR
      concept IS NULL OR length(btrim(concept)) NOT BETWEEN 1 AND 500 OR concept ~ '[[:cntrl:]]' OR
      amount IS NULL OR amount<=0 OR amount IN ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric) OR scale(amount)>2 OR
      length(notes)>500 OR notes ~ U&'[\0001-\001F\007F-\009F]' THEN
    RAISE EXCEPTION USING ERRCODE='P2001', MESSAGE='Datos de gasto inválidos';
  END IF;
  notes := nullif(btrim(notes, U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), '');
  INSERT INTO sgci.expenses(id,spent_on,concept,amount,responsible_id,username,display_name,observations)
    VALUES(expense_id,spent_on,btrim(concept),amount,actor.id,actor.username,actor.display_name,notes)
    ON CONFLICT(id) DO NOTHING;
  SELECT * INTO existing FROM sgci.expenses WHERE id=expense_id FOR UPDATE;
  IF (existing.responsible_id,existing.spent_on,existing.concept,existing.amount,existing.observations)
      IS DISTINCT FROM (actor.id,spent_on,btrim(concept),amount,notes) THEN
    RAISE EXCEPTION USING ERRCODE='P2301', MESSAGE='Identidad de gasto utilizada con otros datos';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION sgci.record_expense(uuid,uuid,date,text,numeric,text) FROM PUBLIC;

-- Keep the previous signature and grants, including its conflict semantics.
CREATE OR REPLACE FUNCTION sgci.record_expense(actor_id uuid, expense_id uuid, spent_on date, concept text, amount numeric)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT sgci.record_expense($1,$2,$3,$4,$5,NULL::text);
$$;
