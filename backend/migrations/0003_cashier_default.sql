-- The HTTP role can insert only identification and credentials, never the role.
ALTER TABLE sgci.users ALTER COLUMN role SET DEFAULT 'CAJERO';
