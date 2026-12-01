-- Adds the "Procurement" role to users.role. Existing roles are unchanged.
-- Run in pgAdmin (Query Tool on IT_Asset_Management). Safe to run again.
-- Use this ONLY if the Knex migration is not used on this database.
BEGIN;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('Super Admin', 'IT Manager', 'IT Administrator', 'IT Support', 'Viewer', 'Procurement'));
COMMIT;
