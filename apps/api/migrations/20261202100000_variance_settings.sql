-- أسباب الفروقات (قائمة مرجعية يديرها المدير) وحد قيمة الفرق الذي يستوجب اعتماد مشرف.
-- Variance reasons (a reference list the manager maintains) and the variance-value threshold that requires a supervisor's approval.

CREATE TABLE variance_reasons (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  active     boolean NOT NULL DEFAULT true,
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_by uuid,
  deleted_at timestamptz
);
CREATE UNIQUE INDEX variance_reasons_company_name_uq ON variance_reasons (company_id, lower(name)) WHERE deleted_at IS NULL;

-- صف واحد لكل شركة؛ غيابه أو NULL = لا اعتماد مطلوب. One row per company; absent or NULL = no approval required.
CREATE TABLE variance_settings (
  company_id uuid PRIMARY KEY REFERENCES companies (id),
  approval_threshold numeric(18, 4) CHECK (approval_threshold IS NULL OR approval_threshold > 0),
  version    integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

ALTER TABLE variance_reasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE variance_reasons FORCE ROW LEVEL SECURITY;
ALTER TABLE variance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE variance_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON variance_reasons
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant_isolation ON variance_settings
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());

-- الأسباب بحذف ناعم (لا DELETE) لأن اعتمادات قديمة ستشير إليها. Reasons are soft-deleted (no DELETE): old approvals will point at them.
GRANT SELECT, INSERT, UPDATE ON variance_reasons TO inventory_app;
GRANT SELECT, INSERT, UPDATE ON variance_settings TO inventory_app;
