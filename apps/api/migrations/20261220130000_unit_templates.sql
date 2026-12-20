-- قوالب وحدات على مستوى الشركة (شاشة الوحدات): كرتونة ×12 وصندوق ×24 وطبلية ×960
-- مرجع يُطبَّق على الأصناف، ومعامل وحدة الصنف يبقى قابلاً للتعديل لكل صنف.
-- Company-level unit templates (the Units screen): carton ×12, box ×24, pallet ×960 as a
-- reference applied to items, while each item unit's factor stays editable per item.
--
-- item_units.template_id يربط وحدة الصنف بقالبها لعدّ الأصناف المستعملة بدقة؛
-- حذف القالب ناعم ولا يمس وحدات الأصناف القائمة ولا قراءاتها.
-- item_units.template_id links an item unit to its template so usage counts are exact;
-- deleting a template is soft and never touches existing item units or their readings.

CREATE TABLE unit_templates (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES companies (id),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  default_factor numeric(18, 6) NOT NULL CHECK (default_factor > 1),
  description    text CHECK (description IS NULL OR length(description) <= 500),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_by     uuid,
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX unit_templates_company_name_uq
  ON unit_templates (company_id, lower(name)) WHERE deleted_at IS NULL;

ALTER TABLE item_units
  ADD COLUMN template_id uuid REFERENCES unit_templates (id);
CREATE INDEX item_units_template_idx ON item_units (template_id) WHERE template_id IS NOT NULL;

ALTER TABLE unit_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_templates
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON unit_templates TO inventory_app;
