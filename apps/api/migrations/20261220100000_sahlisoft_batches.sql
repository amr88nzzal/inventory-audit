-- دفعتا سهلي سوفت: شارة تصدير المهمة وإخفاء الغائب عن آخر استيراد. توسعة فقط.
-- Sahlisoft batches: task export badge and hiding items absent from the latest import. Expand only.

ALTER TABLE audit_tasks
  ADD COLUMN last_exported_at timestamptz,
  ADD COLUMN last_export_kind text,
  ADD COLUMN last_export_fingerprint text;

ALTER TABLE items
  ADD COLUMN source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import')),
  ADD COLUMN import_hidden boolean NOT NULL DEFAULT false,
  ADD COLUMN last_imported_at timestamptz;
CREATE INDEX items_import_hidden_idx ON items (company_id, import_hidden) WHERE deleted_at IS NULL;
