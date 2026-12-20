import { z } from 'zod';
import { paginationSchema } from './pagination';
import { DECIMAL_PATTERN } from './units';

// الباركود: بلا فراغات، حتى 64 حرفاً (يشمل EAN/UPC/Code128 وأكواد داخلية).
// Barcode: no whitespace, up to 64 chars (EAN/UPC/Code128 and internal codes).
export const BARCODE_PATTERN = /^[^\s\p{Cc}]{1,64}$/u;
// بادئة AIM لمعرّف الرمزية: قارئات GS1-128 ترسل ]C1 قبل البيانات (و]E0 لـEAN و]d2 لـDataMatrix…).
// ليست جزءاً من الباركود المخزن، فتُجرَّد عند كل إدخال حتى يطابق المسح الصنف.
// AIM symbology identifier: GS1-128 readers send ]C1 before the data (]E0 for EAN, ]d2 for
// DataMatrix…). It is not part of the stored barcode, so it is stripped on every entry point.
export const normalizeBarcode = (value: string): string =>
  value.trim().replace(/^\][A-Za-z][0-9]/u, '');

// صيغ مكافئة لباركود رقمي عند المطابقة فقط: حشو GTIN بالأصفار (UPC/EAN/GTIN-14)
// وسلسلة GS1 تحمل GTIN ثم بيانات إضافية (تسلسلي) بلا فواصل ظاهرة. لا نغيّر
// الباركود المخزن ولا حدث المسح؛ نوسّع مرشحات البحث فلا يضيع صنف معرّف.
// Equivalent forms of a numeric barcode, for matching only: GTIN zero-padding
// (UPC/EAN/GTIN-14) and a GS1 string carrying a GTIN plus extra data (serial)
// with no visible separators. Stored barcodes and scan events stay untouched;
// only lookup candidates widen, so a defined item is never lost.
export const barcodeCandidates = (value: string): string[] => {
  const code = normalizeBarcode(value);
  const out = new Set<string>([code]);
  if (!/^\d+$/u.test(code)) return [...out];
  const addGtinForms = (gtin: string) => {
    const bare = gtin.replace(/^0+/u, '') || '0';
    out.add(bare);
    for (const len of [8, 12, 13, 14]) if (bare.length <= len) out.add(bare.padStart(len, '0'));
  };
  if (code.length >= 8 && code.length <= 14) addGtinForms(code);
  // معرّف تطبيق GS1 ‏01/02 يتبعه GTIN-14 ثم بيانات أخرى. GS1 AI 01/02, then a GTIN-14, then more data.
  if (/^0[12]\d{14}/u.test(code)) addGtinForms(code.slice(2, 16));
  // GTIN-14 يتبعه تسلسلي ملتصق كما ترسله بعض القارئات بعد تجريد الفواصل.
  // A GTIN-14 followed by a glued-on serial, as some readers send after stripping separators.
  if (code.length > 14) addGtinForms(code.slice(0, 14));
  return [...out];
};
export const barcodeSchema = z
  .string()
  .transform(normalizeBarcode)
  .pipe(z.string().regex(BARCODE_PATTERN, 'Invalid barcode'));
export const nameSchema = z.string().trim().min(1).max(200);
export const shortText = z.string().trim().min(1).max(120);

// مبلغ بأربع خانات عشرية كحد أقصى؛ نص لا رقم. An amount with at most 4 decimals; a string, never a number.
export const priceSchema = z
  .string()
  .trim()
  .regex(/^\d{1,14}(\.\d{1,4})?$/, 'Invalid amount');
// نسبة مئوية 0–100 بأربع خانات. A percentage 0–100 with up to 4 decimals.
export const percentSchema = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,4})?$/, 'Invalid percentage')
  .refine((v) => Number(v) <= 100, { message: 'Must be at most 100' });
// معامل الوحدة: أكبر من 1 (الأساسية ضمنية بمعامل 1). A unit factor: greater than 1 (the base unit is implicit, factor 1).
export const factorSchema = z
  .string()
  .trim()
  .regex(DECIMAL_PATTERN, 'Invalid factor')
  .refine((v) => Number(v) > 1, { message: 'Factor must be greater than 1' });

// وحدة تعبئة: الاسم والمعامل وباركود اختياري (مسحه يختار الوحدة). المعرّف عند التعديل يثبّت هوية الوحدة،
// وnull يمسح الباركود. templateId يربطها بقالب وحدة الشركة المختار من القائمة المنسدلة
// (null = وحدة حالية غير مرتبطة بقالب، وغيابه يبقي الربط القائم).
// A pack unit: name, factor and an optional barcode (scanning it selects the unit).
// The id on update pins the unit's identity; null clears the barcode. templateId links it
// to the company unit template chosen from the dropdown (null = a current unit not linked
// to a template; omitting it keeps the existing link).
export const itemUnitSchema = z
  .object({
    id: z.uuid().optional(),
    name: shortText,
    factor: factorSchema,
    barcode: barcodeSchema.nullable().optional(),
    templateId: z.uuid().nullable().optional(),
  })
  .strict();

const unitsSchema = z
  .array(itemUnitSchema)
  .max(10)
  .refine((u) => new Set(u.map((x) => x.name.toLowerCase())).size === u.length, {
    message: 'Duplicate unit names',
  })
  .refine(
    (u) => {
      const codes = u.map((x) => x.barcode).filter((b): b is string => Boolean(b));
      return new Set(codes).size === codes.length;
    },
    { message: 'Duplicate unit barcodes' },
  )
  .refine(
    (u) => {
      const ids = u.map((x) => x.id).filter(Boolean);
      return new Set(ids).size === ids.length;
    },
    { message: 'Duplicate unit ids' },
  );

export const addItemBarcodeSchema = z.object({ barcode: barcodeSchema }).strict();

// قالب وحدة على مستوى الشركة (كرتونة ×12، صندوق ×24، طبلية ×960): يُطبَّق على صنف
// فينشئ وحدة تعبئة بمعامل قابل للتعديل لكل صنف، فالقالب مرجع لا قيد.
// A company-level unit template (carton ×12, box ×24, pallet ×960): applying it to an
// item creates a pack unit whose factor stays editable per item; the template is a reference, not a constraint.
export const createUnitTemplateSchema = z
  .object({
    name: shortText,
    defaultFactor: factorSchema,
    description: z.string().trim().max(500).optional(),
  })
  .strict();
export const updateUnitTemplateSchema = z
  .object({
    version: z.number().int().positive(),
    name: shortText.optional(),
    defaultFactor: factorSchema.optional(),
    description: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
// تطبيق قالب على صنف: المعامل والباركود اختياريان (الافتراضي من القالب، والباركود يُسجَّل لاحقاً من بطاقة الصنف).
// Apply a template to an item: factor and barcode are optional (factor defaults to the template's;
// the barcode can be registered later from the item card).
export const applyUnitTemplateSchema = z
  .object({
    itemId: z.uuid(),
    factor: factorSchema.optional(),
    barcode: barcodeSchema.nullable().optional(),
  })
  .strict();
export type CreateUnitTemplateInput = z.infer<typeof createUnitTemplateSchema>;
export type UpdateUnitTemplateInput = z.infer<typeof updateUnitTemplateSchema>;
export type ApplyUnitTemplateInput = z.infer<typeof applyUnitTemplateSchema>;
export type AddItemBarcodeInput = z.infer<typeof addItemBarcodeSchema>;

export const createItemSchema = z
  .object({
    barcode: barcodeSchema,
    sku: shortText.optional(),
    name: nameSchema,
    price: priceSchema.optional(),
    supplier: shortText.optional(),
    category: shortText.optional(),
    accountNo: shortText.optional(),
    baseUnit: shortText.default('قطعة'),
    tolerancePct: percentSchema.optional(),
    units: unitsSchema.default([]),
  })
  .strict()
  .refine((v) => !v.units.some((u) => u.name.toLowerCase() === v.baseUnit.toLowerCase()), {
    message: 'A unit cannot repeat the base unit name',
    path: ['units'],
  })
  .refine((v) => !v.units.some((u) => u.barcode && u.barcode === v.barcode), {
    message: 'A unit barcode cannot repeat the item barcode',
    path: ['units'],
  });

// null يمسح الحقل الاختياري. null clears an optional field. الباركود قابل للتعديل (يُطبع الملصق من جديد).
// The barcode may change (labels get reprinted).
export const updateItemSchema = z
  .object({
    version: z.number().int().positive(),
    barcode: barcodeSchema.optional(),
    sku: shortText.nullable().optional(),
    name: nameSchema.optional(),
    price: priceSchema.nullable().optional(),
    supplier: shortText.nullable().optional(),
    category: shortText.nullable().optional(),
    accountNo: shortText.nullable().optional(),
    baseUnit: shortText.optional(),
    tolerancePct: percentSchema.nullable().optional(),
    units: unitsSchema.optional(),
    active: z.boolean().optional(),
    importHidden: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });

export const ITEM_SORTS = ['name', 'barcode', 'createdAt', 'price'] as const;
export const itemListQuerySchema = paginationSchema.extend({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(120).optional(),
  supplier: z.string().trim().max(120).optional(),
  active: z.enum(['true', 'false']).optional(),
  includeHidden: z.enum(['true', 'false']).optional(),
  sort: z.enum(ITEM_SORTS).default('name'),
  dir: z.enum(['asc', 'desc']).default('asc'),
});

// حذف جماعي: إما معرّفات محدّدة (حتى 500) أو كل ما يطابق الفلتر ({} = كل الأصناف) مع العدد المتوقع كي لا يُحذف أكثر مما رآه المستخدم.
// Bulk delete: either chosen ids (up to 500) or everything matching a filter ({} = all items) with the expected count so no more is deleted than the user saw.
export const BULK_DELETE_MAX_IDS = 500;
export const bulkDeleteItemsSchema = z.union([
  z.object({ ids: z.array(z.uuid()).min(1).max(BULK_DELETE_MAX_IDS) }).strict(),
  z
    .object({
      filter: z
        .object({
          q: itemListQuerySchema.shape.q,
          category: itemListQuerySchema.shape.category,
          supplier: itemListQuerySchema.shape.supplier,
          active: itemListQuerySchema.shape.active,
        })
        .strict(),
      expectedCount: z.number().int().positive(),
    })
    .strict(),
]);
export type BulkDeleteItemsInput = z.infer<typeof bulkDeleteItemsSchema>;

export type CreateItemInput = z.infer<typeof createItemSchema>;
export type UpdateItemInput = z.infer<typeof updateItemSchema>;
export type ItemListQuery = z.infer<typeof itemListQuerySchema>;
export type ItemUnitInput = z.infer<typeof itemUnitSchema>;
