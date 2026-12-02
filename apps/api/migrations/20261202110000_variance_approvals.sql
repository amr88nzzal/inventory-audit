-- اعتماد المشرف للفروقات الكبيرة: صف لكل (مهمة، صنف) بالفرق الذي اعتُمد. إن تغيّر الفرق بعد إعادة عدّ لم يعد الاعتماد صالحاً ويُعتمد من جديد (يُستبدل الصف ويبقى السجل في audit_log).
-- Supervisor approval of large variances: one row per (task, item) holding the approved difference. If a recount changes the difference the approval is stale and is redone (the row is replaced; history stays in audit_log).

CREATE TABLE audit_task_variance_approvals (
  task_id     uuid NOT NULL REFERENCES audit_tasks (id),
  item_id     uuid NOT NULL REFERENCES items (id),
  company_id  uuid NOT NULL REFERENCES companies (id),
  reason_id   uuid NOT NULL REFERENCES variance_reasons (id),
  note        text CHECK (note IS NULL OR length(note) <= 500),
  difference  numeric(18, 4) NOT NULL,
  approved_by uuid NOT NULL REFERENCES users (id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, item_id)
);

ALTER TABLE audit_task_variance_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_task_variance_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_task_variance_approvals
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON audit_task_variance_approvals TO inventory_app;
