import { z } from 'zod';
import { barcodeSchema, nameSchema, priceSchema, shortText } from './items';
import { paginationSchema } from './pagination';

export const PENDING_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type PendingStatus = (typeof PENDING_STATUSES)[number];

const noteSchema = z.string().trim().min(1).max(500);

// الموظف يسجّل المادة: الباركود والاسم إلزاميان، والصورتان اختياريتان (معرّفا ملفين مرفوعين مسبقاً).
// The auditor registers the item: barcode and name are required; photos are optional (ids of files uploaded first).
export const createPendingItemSchema = z
  .object({
    barcode: barcodeSchema,
    name: nameSchema,
    price: priceSchema.optional(),
    note: noteSchema.optional(),
    productPhotoId: z.uuid().optional(),
    barcodePhotoId: z.uuid().optional(),
  })
  .strict();
export type CreatePendingItemInput = z.infer<typeof createPendingItemSchema>;

// الاعتماد ينشئ صنفاً؛ المراجع يصحّح الاسم والسعر ويضيف الفئة والمورد قبل الحفظ.
// Approval creates an item; the reviewer can fix the name and price and add category and supplier first.
export const approvePendingItemSchema = z
  .object({
    version: z.number().int().min(1),
    name: nameSchema.optional(),
    price: priceSchema.nullable().optional(),
    category: shortText.optional(),
    supplier: shortText.optional(),
  })
  .strict();
export type ApprovePendingItemInput = z.infer<typeof approvePendingItemSchema>;

// الربط: الباركود المجهول يصير باركوداً بديلاً لصنف قائم بدل إنشاء صنف جديد.
// Link: the unknown barcode becomes an alternative barcode of an existing item instead of creating a new item.
export const linkPendingItemSchema = z
  .object({ version: z.number().int().min(1), itemId: z.uuid() })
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
