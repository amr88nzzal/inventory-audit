import { ApiError } from './api';
import type { ApiClient } from './api';
import { parseQuantity } from './scan-events';
import type { ScanPayload } from './scan-events';
import { loadQueue, saveQueue } from './sync';
import type { QueueStorage } from './sync';
import { voidErrorMessage } from './my-counts';

// آخر المواد الممسوحة في الجلسة للتأكد منها وتعديل كميتها. القائمة في الذاكرة فقط؛ السجل الدائم هو «عدّاتي».
// The latest scans of the session, for double-checking and fixing a quantity. The list is in memory only; the permanent record is "My counts".
export const RECENT_MAX = 6;

export interface RecentScan {
  id: string;
  barcode: string;
  // اسم الصنف إن عُرف، وإلا null (غير معرّف أو دون اتصال). The item name if known, else null (unknown or offline).
  name: string | null;
  quantity: string;
  // موقع العدّة إن وُجد، ليبقى عند استبدالها بتعديل الكمية. The count's location, so it survives a quantity-edit replacement.
  locationId?: string;
}

// الأحدث أولاً وبحد أقصى. Newest first, capped.
export const pushRecent = (
  list: readonly RecentScan[],
  entry: RecentScan,
  max: number = RECENT_MAX,
): RecentScan[] => [entry, ...list.filter((r) => r.id !== entry.id)].slice(0, max);

// يُحدَّث اسم الصنف عند وصول نتيجة البحث. Fill in the name when the lookup answers.
export const setRecentName = (
  list: readonly RecentScan[],
  id: string,
  name: string | null,
): RecentScan[] => list.map((r) => (r.id === id ? { ...r, name } : r));

export const replaceRecent = (
  list: readonly RecentScan[],
  oldId: string,
  next: Partial<RecentScan>,
): RecentScan[] => list.map((r) => (r.id === oldId ? { ...r, ...next } : r));

// تعديل كمية عدّ ما زال في الطابور (لم يُرسل): نغيّر الحمولة محلياً فلا يصل الخادم إلا الرقم الصحيح.
// Edit the quantity of a count still in the queue (unsent): change the payload locally so the server only ever sees the right number.
// يعيد false إن لم يعد في الطابور (أُرسل). Returns false when it is no longer queued (already sent).
export const editQueuedQuantity = async (
  storage: QueueStorage,
  id: string,
  quantity: string,
): Promise<boolean> => {
  const queue = await loadQueue(storage);
  const op = queue.find((q) => q.id === id);
  if (!op) return false;
  const payload: ScanPayload = { ...(op.payload as ScanPayload), quantity };
  await saveQueue(
    storage,
    queue.map((q) => (q.id === id ? { ...q, payload } : q)),
  );
  return true;
};

interface Row {
  id: string;
  status: string;
  code?: string;
}

// تعديل كمية عدّ أُرسل: إبطال القديم وعدّ جديد بالكمية الصحيحة في دفعة واحدة (السجل للإضافة فقط). متصل فقط.
// Edit the quantity of a sent count: void the old one and add a new count with the right quantity in one batch (the log is append-only). Online only.
// يعيد رسالة الخطأ أو null عند النجاح. Returns an error message, or null on success.
export const replaceSentCount = async (
  api: Pick<ApiClient, 'post'>,
  input: {
    taskId: string;
    oldId: string;
    barcode: string;
    quantity: string;
    newId: string;
    now: Date;
    voidId: string;
    locationId?: string;
  },
): Promise<string | null> => {
  const at = input.now.toISOString();
  try {
    const rows = await api.post<Row[]>(`/tasks/${encodeURIComponent(input.taskId)}/scans`, {
      events: [
        { id: input.voidId, kind: 'void', voidsId: input.oldId, scannedAt: at },
        {
          id: input.newId,
          kind: 'count',
          barcode: input.barcode,
          quantity: input.quantity,
          scannedAt: at,
          ...(input.locationId ? { locationId: input.locationId } : {}),
        },
      ],
    });
    for (const id of [input.voidId, input.newId]) {
      const r = rows.find((x) => x.id === id);
      if (!r) return voidErrorMessage(null);
      if (r.status === 'rejected') return voidErrorMessage(r.code);
    }
    return null;
  } catch (e) {
    return voidErrorMessage(e instanceof ApiError ? e.code : null);
  }
};

// يقرّ النص كمية صالحة جديدة أم لا (فارغ أو غير صالح أو مطابق للحالية = لا تغيير). Whether the text is a valid, different quantity.
export const validEdit = (text: string, current: string): string | null => {
  const q = parseQuantity(text);
  return q !== null && Number(q) !== Number(current) ? q : null;
};
