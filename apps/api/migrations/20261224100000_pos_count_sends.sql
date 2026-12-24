-- إرسال نتائج مهمة مغلقة إلى نقطة البيع: صف واحد لكل مهمة. session_id هو معرّف الجلسة هناك ويُحفظ قبل
-- الإرسال، فإعادة المحاولة بعد انقطاع تستعمله نفسه ولا تفتح جلسة ثانية.
-- Sending a closed task's results to the POS: one row per task. session_id is the session's id over there and is
-- saved before sending, so a retry after a dropped connection reuses it and never opens a second session.
CREATE TABLE pos_count_sends (
  task_id         uuid PRIMARY KEY REFERENCES audit_tasks (id),
  company_id      uuid NOT NULL REFERENCES companies (id),
  session_id      uuid NOT NULL,
  -- pending: لم يصل تأكيد نقطة البيع بعد؛ وما عداها حالة الجلسة هناك.
  -- pending: the POS has not confirmed yet; anything else is the session's state over there.
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'closed', 'cancelled')),
  document_number text,
  items           integer NOT NULL DEFAULT 0,
  -- أسماء ما لم يُرسل أو لم تقبله نقطة البيع. Names of items not sent, or refused by the POS.
  skipped         jsonb NOT NULL DEFAULT '[]',
  sent_at         timestamptz,
  sent_by         uuid REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE pos_count_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_count_sends FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pos_count_sends
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON pos_count_sends TO inventory_app;

ALTER TABLE pos_sync_runs DROP CONSTRAINT pos_sync_runs_kind_check;
ALTER TABLE pos_sync_runs ADD CONSTRAINT pos_sync_runs_kind_check
  CHECK (kind IN ('test', 'preview', 'apply', 'balances', 'counts'));
