-- المواد غير المعرّفة: باركود مسحه موظف ولا صنف له. يسجّله بالاسم والسعر والصور، ثم يعتمده مراجع (يُنشأ صنف) أو يرفضه.
-- Unknown items: a barcode an auditor scanned that has no item. They register it with name, price and photos,
-- then a reviewer approves (an item is created) or rejects it.
--
-- لا نعدّل سجلات العدّ (إضافة فقط): نتائج الجرد الحية تربط العدّ المجهول بالصنف عبر الباركود بعد إنشائه.
-- Count records are never edited (append-only): live results link an unknown count to the item by barcode once it exists.

CREATE TABLE pending_items (
  id               uuid PRIMARY KEY,
  company_id       uuid NOT NULL REFERENCES companies (id),
  barcode          text NOT NULL CHECK (barcode ~ '^[^\s[:cntrl:]]{1,64}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  price            numeric(18, 4) CHECK (price IS NULL OR price >= 0),
  note             text CHECK (note IS NULL OR length(note) <= 500),
  product_photo_id uuid REFERENCES files (id),
  barcode_photo_id uuid REFERENCES files (id),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  item_id          uuid REFERENCES items (id),
  review_note      text CHECK (review_note IS NULL OR length(review_note) <= 500),
  reviewed_by      uuid REFERENCES users (id),
  reviewed_at      timestamptz,
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL REFERENCES users (id),
  updated_by       uuid,
  deleted_at       timestamptz,
  CONSTRAINT pending_items_review_shape CHECK (
    (status = 'pending' AND item_id IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status = 'approved' AND item_id IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    OR (status = 'rejected' AND item_id IS NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_note IS NOT NULL)
  )
);
-- باركود واحد معلّق لكل شركة: الموظف الثاني يرى الأول ولا يكرّر. One pending registration per barcode per company.
CREATE UNIQUE INDEX pending_items_company_barcode_pending_uq
  ON pending_items (company_id, barcode) WHERE status = 'pending' AND deleted_at IS NULL;
CREATE INDEX pending_items_company_status_idx
  ON pending_items (company_id, status, created_at DESC) WHERE deleted_at IS NULL;

ALTER TABLE pending_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE pending_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pending_items
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON pending_items TO inventory_app;
