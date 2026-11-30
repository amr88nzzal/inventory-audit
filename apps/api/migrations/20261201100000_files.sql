-- الملفات (صور فقط الآن): تُخزَّن في القاعدة كي تشملها النسخ الاحتياطية والمعاملات وعزل الشركات (RLS) دون وحدة تخزين منفصلة.
-- Files (images only for now): stored in the database so backups, transactions and tenant isolation (RLS) cover them
-- without a separate storage volume. The access layer is abstracted, so moving to object storage later is a swap.
--
-- ثابتة بعد الرفع: لا UPDATE ولا DELETE. الملف اليتيم يُنظَّف بمهمة لاحقة.
-- Immutable once uploaded: no UPDATE or DELETE. Orphans are cleaned by a later job.

CREATE TABLE files (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id),
  purpose    text NOT NULL CHECK (purpose IN ('item_photo', 'product_photo', 'barcode_photo', 'damage_photo')),
  mime       text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256     text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content    bytea NOT NULL CHECK (octet_length(content) = size_bytes),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE INDEX files_company_created_idx ON files (company_id, created_at DESC);

ALTER TABLE files ENABLE ROW LEVEL SECURITY;
ALTER TABLE files FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON files
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT ON files TO inventory_app;
