import { z } from 'zod';

// ربط نقطة البيع (Orcastra): عقد القراءة الذي يستهلكه الجرد، ومواصفته الكاملة في
// docs/pos-integration-orcastra-ar.md. نقطة البيع مصدر الأصناف والوحدات والمستودعات
// والأرصدة، والجرد لا يرسل إليها إلا نتائج مهمة مغلقة تُراجَع هناك قبل أن تغيّر رصيداً.
// POS (Orcastra) integration: the read contract the audit consumes (full spec in
// docs/pos-integration-orcastra-ar.md). The POS is the source of items, units,
// warehouses and balances; the audit sends it only a closed task's results, which
// are reviewed there before any stock changes.

const decimal = z
  .string()
  .trim()
  .regex(/^-?\d{1,14}(\.\d{1,6})?$/, 'decimal');
const positiveDecimal = decimal.refine((v) => Number(v) > 0, 'positive');
const externalId = z.string().trim().min(1).max(100);
const name = z.string().trim().min(1).max(300);
const optionalName = z.string().trim().max(300).nullable().default(null);
const stamp = z.string().trim().min(1).max(64);

export const posPingSchema = z.object({
  tenant: z.object({
    id: externalId,
    slug: z.string().trim().min(1).max(100),
    name: name,
  }),
  branch: z
    .object({ id: externalId, code: z.string().trim().max(40).nullable().default(null) })
    .nullable()
    .default(null),
  apiVersion: z.number().int().positive(),
  serverTime: stamp,
});
export type PosPing = z.infer<typeof posPingSchema>;

const entityBase = {
  id: externalId,
  updatedAt: stamp.nullable().default(null),
  revision: z.number().int().nonnegative().nullable().default(null),
  deletedAt: stamp.nullable().default(null),
};

export const posWarehouseSchema = z.object({
  ...entityBase,
  code: z.string().trim().max(60).nullable().default(null),
  nameAr: name,
  nameEn: optionalName,
  branchId: externalId.nullable().default(null),
  branchCode: z.string().trim().max(40).nullable().default(null),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});
export type PosWarehouse = z.infer<typeof posWarehouseSchema>;

export const posUnitSchema = z.object({
  ...entityBase,
  nameAr: name,
  nameEn: optionalName,
  code: z.string().trim().max(20).nullable().default(null),
  allowsFraction: z.boolean().default(false),
});
export type PosUnit = z.infer<typeof posUnitSchema>;

export const posCategorySchema = z.object({
  ...entityBase,
  parentId: externalId.nullable().default(null),
  code: z.string().trim().max(60).nullable().default(null),
  nameAr: name,
  nameEn: optionalName,
  isActive: z.boolean().default(true),
});
export type PosCategory = z.infer<typeof posCategorySchema>;

export const posSupplierSchema = z.object({
  ...entityBase,
  code: z.string().trim().max(60).nullable().default(null),
  nameAr: name,
  nameEn: optionalName,
  isActive: z.boolean().default(true),
});
export type PosSupplier = z.infer<typeof posSupplierSchema>;

export const posItemSchema = z.object({
  ...entityBase,
  code: z.string().trim().min(1).max(60),
  nameAr: name,
  nameEn: optionalName,
  groupId: externalId.nullable().default(null),
  // الصنف في orcastra لا يحمل مورداً اليوم؛ الحقل اختياري للمستقبل.
  // An orcastra item carries no supplier today; optional for the future.
  supplierId: externalId.nullable().default(null),
  nature: z.string().trim().max(40).default('trade'),
  isActive: z.boolean().default(true),
  baseUnitId: externalId,
  units: z
    .array(
      z.object({
        unitId: externalId,
        factor: positiveDecimal,
        price: decimal.nullable().default(null),
      }),
    )
    .min(1)
    .max(20),
  barcodes: z
    .array(
      z.object({
        barcode: z.string().trim().min(1).max(64),
        unitId: externalId,
        variantId: externalId.nullable().default(null),
      }),
    )
    .max(200)
    .default([]),
  variants: z
    .array(
      z.object({
        id: externalId,
        code: z.string().trim().max(60).nullable().default(null),
        nameAr: name,
        nameEn: optionalName,
      }),
    )
    .max(200)
    .default([]),
});
export type PosItem = z.infer<typeof posItemSchema>;

export const posBalanceSchema = z.object({
  itemId: externalId,
  variantId: externalId.nullable().default(null),
  quantityBase: decimal,
});
export type PosBalance = z.infer<typeof posBalanceSchema>;

// إعدادات الاتصال في الجرد: المفتاح لا يعود للواجهة بعد حفظه إلا آخر أربعة أحرف.
// Connection settings in the audit: the key never returns to the UI after saving,
// only its last four characters.
export const posConnectionInputSchema = z
  .object({
    baseUrl: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .refine((v) => {
        try {
          const u = new URL(v);
          return (
            u.protocol === 'https:' ||
            (u.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(u.hostname))
          );
        } catch {
          return false;
        }
      }, 'https url'),
    // فارغ = إبقاء المفتاح المحفوظ. Empty keeps the saved key.
    apiKey: z.string().trim().min(8).max(300).optional(),
    enabled: z.boolean().default(true),
  })
  .strict();
export type PosConnectionInput = z.infer<typeof posConnectionInputSchema>;

export interface PosConnectionView {
  configured: boolean;
  baseUrl: string | null;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  enabled: boolean;
  tenantName: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastSyncAt: string | null;
  lastStatus: string | null;
}

export interface PosSyncCounts {
  warehouses: { created: number; updated: number; unchanged: number };
  units: { created: number; updated: number; unchanged: number };
  categories: { created: number; updated: number; unchanged: number };
  suppliers: { created: number; updated: number; unchanged: number };
  items: { created: number; updated: number; unchanged: number; deactivated: number };
  conflicts: { barcode: string; itemCode: string; reason: string }[];
  skipped: { itemCode: string; reason: string }[];
}

export interface PosSyncRunView {
  id: string;
  kind: 'test' | 'preview' | 'apply' | 'balances' | 'counts';
  status: 'ok' | 'failed';
  counts: PosSyncCounts | Record<string, unknown> | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

// نتائج مهمة مغلقة تُرسَل إلى نقطة البيع فتصير جلسة جرد يراجعها مديرها هناك.
// A closed task's results, sent to the POS where they become a count session its manager reviews.
export const POS_MAX_COUNT_LINES = 20_000;
export interface PosCountPayload {
  id: string;
  warehouseId: string;
  name: string;
  sentBy: string;
  partial: boolean;
  lines: {
    itemId: string;
    variantId: string | null;
    quantityBase: string;
    countedAt: string;
    countedBy: string;
  }[];
}
export const posCountStatusSchema = z.object({
  id: externalId,
  status: z.enum(['open', 'closed', 'cancelled']),
  documentNumber: z.string().trim().max(60).nullable().default(null),
});
export type PosCountStatus = z.infer<typeof posCountStatusSchema>;
export const posCountResultSchema = posCountStatusSchema.extend({
  skipped: z
    .array(z.object({ itemId: externalId, variantId: externalId.nullable().default(null) }))
    .default([]),
});
export type PosCountResult = z.infer<typeof posCountResultSchema>;

export interface PosCountSendView {
  // الربط مفعّل ومستودع المهمة مربوط والمهمة مغلقة. The link is on, the warehouse is linked and the task is closed.
  available: boolean;
  // null = لم تُرسَل. pending = لم يصل تأكيد، فأعد المحاولة. null = never sent; pending = unconfirmed, so retry.
  status: 'pending' | 'open' | 'closed' | 'cancelled' | null;
  documentNumber: string | null;
  sentAt: string | null;
  sentBy: string | null;
  items: number;
  skipped: string[];
}
