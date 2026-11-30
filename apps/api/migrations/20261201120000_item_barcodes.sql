-- باركودات بديلة للصنف: صنف واحد قد يحمل أكثر من باركود (عبوة قديمة، مورد آخر). تُضاف من مراجع المواد غير المعرّفة أو من شاشة الصنف.
-- Alternative barcodes of an item: one item can carry several barcodes (old packaging, another supplier). Added by the unknown-item
-- reviewer or from the item screen.
--
-- التفرّد بين الأصناف والبدائل (باركود لا يتكرر في الاثنين) يضمنه الكود داخل المعاملة؛ هنا التفرّد بين البدائل نفسها.
-- Uniqueness across items and aliases is enforced in code inside the transaction; here, uniqueness among aliases.

CREATE TABLE item_barcodes (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id),
  item_id    uuid NOT NULL REFERENCES items (id),
  barcode    text NOT NULL CHECK (barcode ~ '^[^\s[:cntrl:]]{1,64}$'),
  version    integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users (id),
  updated_by uuid,
  deleted_at timestamptz
);
CREATE UNIQUE INDEX item_barcodes_company_barcode_uq
  ON item_barcodes (company_id, barcode) WHERE deleted_at IS NULL;
CREATE INDEX item_barcodes_item_idx ON item_barcodes (item_id) WHERE deleted_at IS NULL;

ALTER TABLE item_barcodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_barcodes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON item_barcodes
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON item_barcodes TO inventory_app;
