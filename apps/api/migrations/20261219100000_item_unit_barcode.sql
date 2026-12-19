-- باركود وحدة التعبئة (دمج الجرد، المرحلة 2): مسح الصندوق يختار الوحدة ومعاملها تلقائياً.
-- Pack-unit barcode (inventory merge, phase 2): scanning the box selects the unit and its factor automatically.
--
-- فضاء باركود واحد داخل الشركة عبر الأصناف والبدائل والوحدات: التفرّد هنا داخل الوحدات،
-- وبين الجداول يفحصه الكود داخل المعاملة (نمط الأصناف/البدائل القائم).
-- One barcode namespace per company across items, aliases and units: uniqueness here is within
-- units; across tables the code checks inside the transaction (the existing items/aliases pattern).
--
-- هوية الوحدة صارت ثابتة (تحديث في المكان لا حذف وإعادة إدخال)، فيحتاج الجدول UPDATE.
-- Unit identity is now stable (update in place, not delete-and-reinsert), so the table needs UPDATE.

ALTER TABLE item_units
  ADD COLUMN barcode text
  CHECK (barcode IS NULL OR barcode ~ '^[^\s[:cntrl:]]{1,64}$');
CREATE UNIQUE INDEX item_units_company_barcode_uq
  ON item_units (company_id, barcode) WHERE barcode IS NOT NULL;
GRANT UPDATE ON item_units TO inventory_app;
