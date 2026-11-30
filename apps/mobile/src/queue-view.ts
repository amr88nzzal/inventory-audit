import type { QueuedOp } from '@inventory/shared';

// عرض الطابور للمستخدم: باركود وكمية وحالة وسبب الفشل بالعربية. رموز الخطأ من الخادم أو من العميل.
// The queue as the user sees it: barcode, quantity, state, and the failure reason in Arabic (server or client codes).
const REASONS: Record<string, string> = {
  NETWORK: 'لا اتصال',
  UNKNOWN_ITEM: 'باركود غير معرّف',
  RECOUNT_RESTRICTED: 'الصنف في إعادة عدّ لمراجع آخر',
  INVALID_LOCATION: 'موقع غير صالح',
  IDEMPOTENCY_KEY_REUSED: 'معرّف مكرر بحدث مختلف',
  TASK_NOT_RUNNING: 'المهمة ليست جارية',
  NOT_FOUND: 'المهمة غير موجودة أو غير مسندة إليك',
  BAD_RESPONSE: 'ردّ غير متوقع من الخادم',
  VALIDATION_ERROR: 'بيانات غير صالحة',
};

export interface QueueRow {
  id: string;
  barcode: string;
  quantity: string;
  state: 'pending' | 'failed';
  reason: string | null;
}

export const describeQueue = (queue: readonly QueuedOp[]): QueueRow[] =>
  [...queue]
    // الفاشل أولاً ثم الأحدث، فما يحتاج قراراً يظهر في الأعلى. Failed first, then newest: what needs a decision is on top.
    .sort(
      (a, b) =>
        Number(b.status === 'failed') - Number(a.status === 'failed') || b.createdAt - a.createdAt,
    )
    .map((q) => {
      const p = (q.payload ?? {}) as { barcode?: unknown; quantity?: unknown };
      return {
        id: q.id,
        barcode: typeof p.barcode === 'string' ? p.barcode : '—',
        quantity: typeof p.quantity === 'string' ? p.quantity : '—',
        state: q.status,
        reason: q.lastError ? (REASONS[q.lastError] ?? q.lastError) : null,
      };
    });
