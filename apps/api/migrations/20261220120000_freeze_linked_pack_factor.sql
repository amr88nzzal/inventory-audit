-- تجميد معامل ربط المجهول كوحدة تعبئة: قراءة سُجّلت قبل أن يصير باركودها باركود
-- وحدة تعبئة كانت تُحسب بمعامل الوحدة الحالي، فتغيير المعامل بعد الربط كان يغيّرها
-- بأثر رجعي، بخلاف قراءات ما بعد الربط المجمّدة كميتها الأساسية وقت المسح.
-- Freezing the pack-link factor: a reading recorded before its barcode became a pack-unit
-- barcode was counted by the unit's current factor, so editing the factor after linking
-- changed it retroactively, unlike post-link readings whose base quantity froze at scan time.
--
-- barcode_factor = المعامل لحظة إرفاق الباركود بالوحدة (الربط)، ويبقى ثابتاً ما دام
-- الباركود نفسه مرفقاً؛ تغيير المعامل وحده لا يمسّه، وإرفاق باركود آخر (ربط جديد)
-- يجمّد معامل تلك اللحظة. يفرضه مشغّل فيغطي كل مسارات الكتابة (ربط Pending،
-- إنشاء/تعديل صنف، استيراد) دون استثناء.
-- barcode_factor = the factor at the moment the barcode was attached to the unit (the
-- link), fixed while that same barcode stays attached; a factor-only edit never touches
-- it, and attaching a different barcode (a new link) freezes that moment's factor. A
-- trigger enforces it, covering every write path (pending link, item create/edit, import).
--
-- الوحدات المرتبطة قبل هذه التهجيرة تُملأ بمعاملها الحالي فتبقى قراءاتها محسوبة كما
-- هي الآن تماماً، ومن هذه اللحظة لا يحرّكها تغيير معامل لاحق.
-- Units linked before this migration are backfilled with their current factor, so their
-- readings keep counting exactly as they do now; from here on no factor edit moves them.

ALTER TABLE item_units
  ADD COLUMN barcode_factor numeric(18, 6)
  CHECK (barcode_factor IS NULL OR barcode_factor > 1);

UPDATE item_units SET barcode_factor = factor WHERE barcode IS NOT NULL;

CREATE FUNCTION item_units_freeze_barcode_factor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.barcode_factor := CASE WHEN NEW.barcode IS NULL THEN NULL ELSE NEW.factor END;
  ELSIF NEW.barcode IS DISTINCT FROM OLD.barcode THEN
    NEW.barcode_factor := CASE WHEN NEW.barcode IS NULL THEN NULL ELSE NEW.factor END;
  ELSE
    NEW.barcode_factor := OLD.barcode_factor;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER item_units_freeze_barcode_factor
  BEFORE INSERT OR UPDATE ON item_units
  FOR EACH ROW EXECUTE FUNCTION item_units_freeze_barcode_factor();
