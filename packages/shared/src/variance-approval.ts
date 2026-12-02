import Decimal from 'decimal.js';
import { z } from 'zod';
import { priceSchema } from './items';

const reasonName = z.string().trim().min(1).max(120);
const versionSchema = z.number().int().positive();

export const createVarianceReasonSchema = z.object({ name: reasonName }).strict();
export const updateVarianceReasonSchema = z
  .object({ version: versionSchema, name: reasonName.optional(), active: z.boolean().optional() })
  .strict()
  .refine((v) => v.name !== undefined || v.active !== undefined, { message: 'Nothing to update' });

// موجب = فيه رقم غير صفري (الصيغة تمنع السالب)؛ لا نبني Decimal قبل نجاح الصيغة. Positive = has a non-zero digit (the pattern bars negatives); no Decimal before the pattern passes.
// الحد مبلغ موجب بنص عشري؛ null يعطّل الاعتماد. The threshold is a positive decimal string; null turns approval off.
export const setVarianceThresholdSchema = z
  .object({
    threshold: priceSchema
      .refine((v) => /[1-9]/.test(v), { message: 'Must be positive' })
      .nullable(),
  })
  .strict();

// اعتماد فرق صنف: السبب من القائمة إلزامي، والملاحظة اختيارية. Approving an item's variance: a reason from the list is mandatory, the note optional.
export const approveVarianceSchema = z
  .object({
    itemId: z.uuid(),
    reasonId: z.uuid(),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type ApproveVarianceInput = z.infer<typeof approveVarianceSchema>;

export type CreateVarianceReasonInput = z.infer<typeof createVarianceReasonSchema>;
export type UpdateVarianceReasonInput = z.infer<typeof updateVarianceReasonSchema>;
export type SetVarianceThresholdInput = z.infer<typeof setVarianceThresholdSchema>;

// هل يحتاج الفرق اعتماد مشرف؟ |الفرق × السعر| > الحد. بلا حد أو بلا سعر أو بلا فرق: لا يحتاج.
// الصنف بلا سعر لا تُعرف قيمته فلا يُحجب به الإغلاق (يظهر ذلك في التوثيق).
// Does a variance need a supervisor's approval? |difference × price| > threshold. No threshold, no price or no difference: no.
// An item with no price has no known value, so it never blocks closing (documented).
export const requiresVarianceApproval = (
  difference: string,
  unitPrice: string | null,
  threshold: string | null,
): boolean => {
  if (threshold === null || unitPrice === null) return false;
  return new Decimal(difference).times(unitPrice).abs().gt(threshold);
};
