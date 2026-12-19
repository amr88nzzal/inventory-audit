import { z } from 'zod';
import { barcodeSchema, factorSchema, nameSchema, priceSchema, shortText } from './items';
import { paginationSchema } from './pagination';
import { DECIMAL_PATTERN } from './units';

export const PENDING_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type PendingStatus = (typeof PENDING_STATUSES)[number];

const noteSchema = z.string().trim().min(1).max(500);

// كمية المعلّق: عشرية موجبة كنص (لا number). Pending quantity: a positive decimal string (never a number).
export const pendingQuantitySchema = z
  .string()
  .trim()
  .regex(DECIMAL_PATTERN, 'Invalid quantity')
  .refine((v) => Number(v) > 0, { message: 'Quantity must be greater than 0' });

// الموظف يسجّل المادة: الباركود والاسم إلزاميان، والصورتان اختياريتان (معرّفا ملفين مرفوعين مسبقاً).
// سياق العدّ اختياري: الكمية والوحدة والمهمة والموقع والمورد والفئة ورقم الحساب،
// فيصل المراجعَ ما رآه العدّاد فعلاً.
// The auditor registers the item: barcode and name are required; photos are optional (ids of files uploaded first).
// Count context is optional: quantity, unit, task, location, supplier, category and account no.,
// so the reviewer sees what the counter actually saw.
export const createPendingItemSchema = z
  .object({
    barcode: barcodeSchema,
    name: nameSchema,
    price: priceSchema.optional(),
    note: noteSchema.optional(),
    productPhotoId: z.uuid().optional(),
    barcodePhotoId: z.uuid().optional(),
    quantity: pendingQuantitySchema.optional(),
    unitName: shortText.optional(),
    taskId: z.uuid().optional(),
    locationId: z.uuid().optional(),
    supplier: shortText.optional(),
    category: shortText.optional(),
    accountNo: shortText.optional(),
  })
  .strict();
export type CreatePendingItemInput = z.infer<typeof createPendingItemSchema>;

// الاعتماد ينشئ صنفاً؛ المراجع يصحّح الاسم والسعر ويضيف الفئة والمورد ورقم الحساب
// والوحدة الأساسية قبل الحفظ (الافتراضي من سياق المعلّق).
// Approval creates an item; the reviewer can fix the name and price and add category,
// supplier, account no. and base unit first (defaults come from the pending context).
export const approvePendingItemSchema = z
  .object({
    version: z.number().int().min(1),
    name: nameSchema.optional(),
    price: priceSchema.nullable().optional(),
    category: shortText.optional(),
    supplier: shortText.optional(),
    accountNo: shortText.optional(),
    baseUnit: shortText.optional(),
  })
  .strict();
export type ApprovePendingItemInput = z.infer<typeof approvePendingItemSchema>;

// الربط: الباركود المجهول يصير باركوداً بديلاً لصنف قائم بدل إنشاء صنف جديد، أو —
// مع asPackUnit — باركود وحدة تعبئة له بمعاملها (مسح الصندوق يختار الوحدة).
// Link: the unknown barcode becomes an alternative barcode of an existing item instead
// of creating a new item, or — with asPackUnit — a pack-unit barcode of it with its
// factor (scanning the box selects the unit).
export const linkPendingItemSchema = z
  .object({
    version: z.number().int().min(1),
    itemId: z.uuid(),
    asPackUnit: z.object({ name: shortText, factor: factorSchema }).strict().optional(),
  })
  .strict();
export type LinkPendingItemInput = z.infer<typeof linkPendingItemSchema>;

export const rejectPendingItemSchema = z
  .object({ version: z.number().int().min(1), reason: noteSchema })
  .strict();
export type RejectPendingItemInput = z.infer<typeof rejectPendingItemSchema>;

export const pendingItemListQuerySchema = paginationSchema.extend({
  status: z.enum(PENDING_STATUSES).optional(),
});
export type PendingItemListQuery = z.infer<typeof pendingItemListQuerySchema>;
