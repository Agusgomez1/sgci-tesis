CREATE TABLE sgci.users (
  id uuid PRIMARY KEY,
  username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,63}$'),
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('ADMINISTRADOR', 'CAJERO')),
  active boolean NOT NULL DEFAULT true,
  session_version integer NOT NULL DEFAULT 1 CHECK (session_version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX users_single_administrator ON sgci.users (role) WHERE role = 'ADMINISTRADOR';

-- Invalidation survives reactivation and applies to both channels, including in-flight logins.
CREATE FUNCTION sgci.protect_user_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.role <> OLD.role THEN
    RAISE EXCEPTION 'La identidad y el rol son inmutables';
  END IF;
  IF OLD.role = 'ADMINISTRADOR' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'El Administrador inicial no pertenece al mantenimiento de Cajeros';
  END IF;
  IF NEW.password_hash IS DISTINCT FROM OLD.password_hash OR (OLD.active AND NOT NEW.active) THEN
    NEW.session_version := OLD.session_version + 1;
  ELSE
    NEW.session_version := OLD.session_version;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_identity BEFORE UPDATE ON sgci.users
  FOR EACH ROW EXECUTE FUNCTION sgci.protect_user_identity();

CREATE TABLE sgci.sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid NOT NULL REFERENCES sgci.users(id) ON DELETE RESTRICT,
  user_version integer NOT NULL,
  channel text NOT NULL CHECK (channel IN ('WEB', 'MOBILE')),
  created_at timestamptz(3) NOT NULL,
  last_seen_at timestamptz(3) NOT NULL,
  expires_at timestamptz(3) NOT NULL,
  revoked_at timestamptz(3),
  CHECK (last_seen_at >= created_at AND expires_at > created_at)
);
CREATE INDEX sessions_user ON sgci.sessions(user_id);

-- Separate account and network-origin keys; keep only failures in the active window.
CREATE TABLE sgci.login_limits (
  key text PRIMARY KEY CHECK (key ~ '^(account|ip):[0-9a-f]{64}$'),
  failures timestamptz(3)[] NOT NULL DEFAULT '{}',
  blocked_until timestamptz(3)
);
