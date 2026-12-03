-- Production hardening for the IT Asset Management database.
--
-- Run ONCE as the database owner / admin (e.g. postgres), after the migrations, on the server:
--   psql -U postgres -d IT_Asset_Management -f database/production-hardening.sql
-- Safe to run again. Changes no data.
--
-- What it does:
--   1. Makes audit_logs append-only at database level (no UPDATE, DELETE or TRUNCATE, for anyone).
--   2. Gives the application user exactly the rights the app needs, and nothing more.
--   3. Stops ordinary users from creating objects in the public schema.

BEGIN;

-- 1. Append-only audit trail ------------------------------------------------------------

CREATE OR REPLACE FUNCTION audit_logs_no_modify() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_no_update ON audit_logs;
CREATE TRIGGER trg_audit_logs_no_update
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_no_modify();

DROP TRIGGER IF EXISTS trg_audit_logs_no_truncate ON audit_logs;
CREATE TRIGGER trg_audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_no_modify();

-- 2. Least privilege for the application user -------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'itasset_user') THEN
    RAISE EXCEPTION 'Create the application user itasset_user first (see docs/06-deployment.md).';
  END IF;
END $$;

ALTER ROLE itasset_user NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

GRANT CONNECT ON DATABASE "IT_Asset_Management" TO itasset_user;
GRANT USAGE ON SCHEMA public TO itasset_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO itasset_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO itasset_user;

-- The audit trail: read and add only.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM itasset_user;
GRANT SELECT, INSERT ON audit_logs TO itasset_user;

-- Migration bookkeeping is for the admin, not the app.
DO $$
BEGIN
  IF to_regclass('public.knex_migrations') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE ON knex_migrations FROM itasset_user;
  END IF;
  IF to_regclass('public.knex_migrations_lock') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE ON knex_migrations_lock FROM itasset_user;
  END IF;
END $$;

-- Tables created later by the admin get the same rights automatically.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO itasset_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO itasset_user;

-- 3. No one but the admin creates tables -------------------------------------------------

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM itasset_user;

COMMIT;
