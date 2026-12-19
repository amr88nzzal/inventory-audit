import {
  enqueue,
  isRetryableStatus,
  markFailed,
  markSent,
  nextDue,
  queueStats,
  retryFailed,
  scanEventSchema,
} from '@inventory/shared';
import type { OfflineQueue, QueuedOp, ScanEvent } from '@inventory/shared';

// طابور عدّ الويب الدائم: كل قراءة تُكتب في localStorage قبل إرسالها (write-ahead)،
// فانقطاع قصير أو إعادة تحميل أو إغلاق تبويب لا يفقدها، ومعرّف الحدث الثابت يجعل
// إعادة الإرسال آمنة عند الخادم (duplicate لا عدّ مكرر). لا كتالوج محلي ولا أوفلاين كامل.
// The web count durable queue: every reading is written to localStorage before it is sent
// (write-ahead), so a brief drop, a reload or a closed tab cannot lose it, and the stable
// event id makes a resend safe on the server (duplicate, never a double count).
// No local catalog and no full offline mode.

export interface CountQueueMeta {
  barcode: string;
  quantity: string;
  unitId: string | null;
  unitName: string | null;
  unitFactor: string | null;
  locationId: string | null;
  locationCode: string | null;
  damaged: boolean;
  // اسم الصنف ووحدته الأساسية وما عدّه المستخدم قبلها (من بطاقة البحث إن توفرت) لعرض النتيجة عند الإرسال المتأخر.
  // Item name, base unit and the user's prior count (from the lookup card when available), to render the outcome on a late send.
  name: string | null;
  itemId: string | null;
  baseUnit: string | null;
  mineEntries: number;
  mineBaseQuantity: string;
  mode: 'quick' | 'confirm' | 'plusOne';
}

export interface CountQueuePayload {
  event: ScanEvent;
  meta: CountQueueMeta;
}

export type CountQueue = OfflineQueue;

const keyFor = (taskId: string): string => `inventory.count.queue.v1.${taskId}`;

const isPayload = (v: unknown): v is CountQueuePayload => {
  if (!v || typeof v !== 'object') return false;
  const p = v as { event?: unknown; meta?: unknown };
  return scanEventSchema.safeParse(p.event).success && !!p.meta && typeof p.meta === 'object';
};

// قراءة متسامحة: قيمة تالفة أو حدث غير صالح يُسقط وحده ولا يعطّل الشاشة.
// Tolerant read: a corrupt value or an invalid event drops alone, never breaking the screen.
export const loadCountQueue = (taskId: string): CountQueue => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(keyFor(taskId)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (op): op is QueuedOp =>
        !!op &&
        typeof op === 'object' &&
        typeof (op as QueuedOp).id === 'string' &&
        isPayload((op as QueuedOp).payload),
    );
  } catch {
    return [];
  }
};

// يعيد false إن فشل الحفظ (حصة ممتلئة مثلاً) فلا ندّعي الديمومة كذباً.
// Returns false when saving fails (a full quota, say) so durability is never claimed falsely.
export const saveCountQueue = (taskId: string, queue: CountQueue): boolean => {
  try {
    if (queue.length === 0) localStorage.removeItem(keyFor(taskId));
    else localStorage.setItem(keyFor(taskId), JSON.stringify(queue));
    return true;
  } catch {
    return false;
  }
};

export const enqueueCount = (
  queue: CountQueue,
  payload: CountQueuePayload,
  now: number,
): CountQueue => enqueue(queue, { id: payload.event.id, kind: 'count', payload }, now);

export const payloadOf = (op: QueuedOp): CountQueuePayload => op.payload as CountQueuePayload;

export { markFailed, markSent, nextDue, queueStats, retryFailed };

// حالة الإرسال لتصنيف الفشل: الشبكة (0) والجلسة المنتهية (401) قابلة لإعادة المحاولة
// (قد تعود الجلسة بتسجيل الدخول)، وبقية 4xx دائمة فتُركَن فاشلة بوضوح.
// Failure classification: network (0) and an ended session (401) are retryable (the session
// may return on sign-in); other 4xx are permanent and park as failed, visibly.
export const failureStatus = (status: number): number | null =>
  status === 0 ? null : status === 401 ? 503 : status;

export const isRetryableFailure = (status: number): boolean =>
  isRetryableStatus(failureStatus(status));

// عند عودة الاتصال تصبح المعلّقة مستحقة فوراً دون تصفير محاولاتها.
// When connectivity returns, pending ops become due at once without resetting their attempts.
export const wakePending = (queue: CountQueue, now: number): CountQueue =>
  queue.map((q) => (q.status === 'pending' ? { ...q, nextAttemptAt: now } : q));

export const discardFailed = (queue: CountQueue, id: string): CountQueue =>
  queue.filter((q) => !(q.id === id && q.status === 'failed'));
