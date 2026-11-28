\set ON_ERROR_STOP on
-- Dedicated NEW Neon project only. Run as the project bootstrap administrator.
-- SQL-created roles do not inherit Neon console/API administrative memberships.
CREATE ROLE sgci_migrator LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE sgci_app LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
-- Interactive hidden input; no password literal, history or repository file.
\password sgci_migrator
\password sgci_app
CREATE DATABASE sgci_academic OWNER sgci_migrator;
REVOKE ALL ON DATABASE sgci_academic FROM PUBLIC;
GRANT CONNECT ON DATABASE sgci_academic TO sgci_app;
\connect sgci_academic
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
