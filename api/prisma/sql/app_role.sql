-- Runs after every migration (as the schema owner).
-- The API connects as exam_app, which can only INSERT/SELECT on audit_log,
-- so an application bug or injected query cannot rewrite audit history.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exam_app') THEN
    CREATE ROLE exam_app LOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO exam_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exam_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO exam_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM exam_app;
