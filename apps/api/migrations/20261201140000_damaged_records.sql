-- الكمية التالفة: نوع سجل جديد `damaged` يُحسب منفصلاً عن العدّ السليم والفرق، وصورته إلزامية (purpose = damage_photo).
-- بنوع مستقل تبقى كل استعلامات العدّ (`kind = 'count'`) والجولات وإعادة العدّ والأرصدة كما هي دون أي تعديل.
-- Damaged quantity: a new record kind `damaged`, counted apart from the good count and the variance, with a mandatory photo (purpose = damage_photo).
-- As its own kind, every count query (`kind = 'count'`), the rounds, recounts and balances stay exactly as they were.
-- Expand فقط: عمود جديد قابل للفراغ وقيد أوسع، فلا يكسر الكود القديم أثناء النشر. Expand only: a nullable column and a wider check, so old code keeps working during rollout.

ALTER TABLE audit_records ADD COLUMN photo_file_id uuid REFERENCES files (id);

ALTER TABLE audit_records DROP CONSTRAINT audit_records_kind_check;
ALTER TABLE audit_records ADD CONSTRAINT audit_records_kind_check CHECK (kind IN ('count', 'void', 'damaged'));

ALTER TABLE audit_records DROP CONSTRAINT audit_records_shape;
ALTER TABLE audit_records ADD CONSTRAINT audit_records_shape CHECK (
  (kind = 'count' AND barcode IS NOT NULL AND quantity > 0 AND base_quantity > 0 AND voids_id IS NULL AND photo_file_id IS NULL)
  OR (kind = 'damaged' AND barcode IS NOT NULL AND quantity > 0 AND base_quantity > 0 AND voids_id IS NULL AND photo_file_id IS NOT NULL)
  OR (kind = 'void' AND voids_id IS NOT NULL AND quantity IS NULL AND base_quantity IS NULL AND photo_file_id IS NULL)
);
