-- سجل التدقيق العام: من فعل ماذا ومتى، للإضافة فقط (لا UPDATE ولا DELETE حتى للمالك). يُكتب في معاملة الحدث نفسها.
-- General audit log: who did what and when, append-only (no UPDATE/DELETE even for the owner). Written in the event's own transaction.
-- لا بيانات حساسة في details: معرّفات وأرقام وأسباب فقط. No sensitive data in details: ids, counts and reasons only.

CREATE TABLE audit_log (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES companies (id),
  actor_id    uuid REFERENCES users (id),
  action      text NOT NULL CHECK (action ~ '^[a-z_]+\.[a-z_]+$'),
  entity_type text NOT NULL CHECK (length(entity_type) BETWEEN 1 AND 40),
  entity_id   uuid,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_company_created_idx ON audit_log (company_id, created_at DESC, id DESC);
CREATE INDEX audit_log_company_action_idx ON audit_log (company_id, action, created_at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log (company_id, entity_type, entity_id);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT ON audit_log TO inventory_app;

CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();
