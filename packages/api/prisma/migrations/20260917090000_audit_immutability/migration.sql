-- INV-9: audit_logs is append-only. Enforced in the database, not by
-- convention — ARCHITECTURE.md §14, §4.
--
-- The REVOKE targets the application's least-privilege runtime role
-- ("app_user" per §14). That role is provisioned by ops as part of
-- deployment, not by this migration, so the REVOKE is guarded: it is a
-- no-op in an environment where app_user does not exist yet (e.g. local
-- dev connecting as a superuser), and takes effect the moment that role
-- is created. The trigger itself has no such dependency and always applies.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'REVOKE UPDATE, DELETE ON audit_logs FROM app_user';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION audit_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_no_change ON audit_logs;

CREATE TRIGGER audit_no_change
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_immutable();
