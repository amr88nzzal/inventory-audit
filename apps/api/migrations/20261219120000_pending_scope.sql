-- Pending الموسّع ونطاق المواقع/الأصناف (دمج الجرد، المرحلة 5).
-- Expanded pending items and location/item scope (inventory merge, phase 5).
--
-- Expand فقط: أعمدة اختيارية على pending_items تحمل سياق العدّ (كمية ووحدة ومهمة
-- وموقع ومورد وفئة ورقم حساب)، وجدولا نطاق بسلامة مفاتيح خارجية وRLS بدل مصفوفات.
-- قائمة فارغة في أيٍّ منهما = بلا حصر. قيد «معلّق واحد لكل باركود» يبقى كما هو.
-- Expand only: optional columns on pending_items carry the count context (quantity,
-- unit, task, location, supplier, category, account no.), and two scope tables with
-- foreign-key integrity and RLS instead of arrays. An empty list in either means no
-- restriction. The one-pending-per-barcode constraint stays as it is.

ALTER TABLE pending_items
  ADD COLUMN quantity   numeric(18, 6) CHECK (quantity IS NULL OR quantity > 0),
  ADD COLUMN unit_name  text CHECK (unit_name IS NULL OR length(btrim(unit_name)) BETWEEN 1 AND 120),
  ADD COLUMN task_id    uuid REFERENCES audit_tasks (id),
  ADD COLUMN location_id uuid REFERENCES locations (id),
  ADD COLUMN supplier   text CHECK (supplier IS NULL OR length(btrim(supplier)) BETWEEN 1 AND 120),
  ADD COLUMN category   text CHECK (category IS NULL OR length(btrim(category)) BETWEEN 1 AND 120),
  ADD COLUMN account_no text CHECK (account_no IS NULL OR length(btrim(account_no)) BETWEEN 1 AND 120);
CREATE INDEX pending_items_task_idx
  ON pending_items (task_id) WHERE task_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE task_scope_locations (
  task_id     uuid NOT NULL REFERENCES audit_tasks (id),
  location_id uuid NOT NULL REFERENCES locations (id),
  company_id  uuid NOT NULL REFERENCES companies (id),
  PRIMARY KEY (task_id, location_id)
);
CREATE INDEX task_scope_locations_location_idx ON task_scope_locations (location_id);

CREATE TABLE task_scope_items (
  task_id    uuid NOT NULL REFERENCES audit_tasks (id),
  item_id    uuid NOT NULL REFERENCES items (id),
  company_id uuid NOT NULL REFERENCES companies (id),
  PRIMARY KEY (task_id, item_id)
);
CREATE INDEX task_scope_items_item_idx ON task_scope_items (item_id);

ALTER TABLE task_scope_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_scope_locations FORCE ROW LEVEL SECURITY;
ALTER TABLE task_scope_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_scope_items FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON task_scope_locations
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant_isolation ON task_scope_items
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());

-- النطاق يُستبدل كاملاً عند تعديل المسودة فيحتاج DELETE، ولا يُعدَّل صفاً صفاً.
-- Scope is replaced wholesale when editing a draft, so it needs DELETE, never row updates.
GRANT SELECT, INSERT, DELETE ON task_scope_locations TO inventory_app;
GRANT SELECT, INSERT, DELETE ON task_scope_items TO inventory_app;
