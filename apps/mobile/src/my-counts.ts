import type { ApiClient } from './api';
import { ApiError } from './api';

// قائمة «عدّاتي»: عدّات المستخدم في المهمة مع إمكان إبطال خاطئ منها. الإبطال متصل فقط (الطابور لا يحمل إلا المسح).
// "My counts": the user's own counts in a task, with void for a mistaken one. Void is online-only (the queue carries scans only).
export interface MyCount {
  id: string;
  barcode: string;
  itemName: string | null;
  quantity: string;
  unitName: string | null;
  voided: boolean;
  scannedAt: string;
}
export interface MyCountRow extends MyCount {
  canVoid: boolean;
}
export interface MyCountsTransport {
  get: <T>(path: string) => Promise<T>;
}
export interface VoidTransport {
  post: ApiClient['post'];
}

interface RawScan {
  id: string;
  kind: string;
  userId: string;
  barcode: string | null;
  itemName: string | null;
  quantity: string | null;
  unitName: string | null;
  voided: boolean;
  scannedAt: string;
}

const PAGE_SIZE = 50;

// نصفّي بمعرّف المستخدم لأن من يملك قراءة الكل (مشرف) يستلم عدّات غيره أيضاً. We filter by user id because a reader-of-all (supervisor) also receives others' counts.
export const loadMyCounts = async (api: MyCountsTransport, taskId: string): Promise<MyCount[]> => {
  // المعرّف من الخادم لا من التخزين، فيصحّ بعد إعادة فتح التطبيق. The id comes from the server, not storage, so it holds after an app restart.
  const me = await api.get<{ id: string }>('/auth/me');
  const rows = await api.get<RawScan[]>(
    `/tasks/${encodeURIComponent(taskId)}/scans?kind=count&page=1&pageSize=${PAGE_SIZE}`,
  );
  return rows
    .filter((r) => r.kind === 'count' && r.userId === me.id)
    .map((r) => ({
      id: r.id,
      barcode: r.barcode ?? '',
      itemName: r.itemName,
      quantity: r.quantity ?? '0',
      unitName: r.unitName,
      voided: r.voided,
      scannedAt: r.scannedAt,
    }));
};

// المُبطَل لا يُبطَل ثانية. An already voided count cannot be voided again.
export const describeMyCounts = (rows: readonly MyCount[]): MyCountRow[] =>
  rows.map((r) => ({ ...r, canVoid: !r.voided }));

// حدث الإبطال: معرّف جديد يضمن عدم تكرار الإرسال عند إعادة الضغط. A fresh id keeps a repeated press from double-sending.
export const buildVoidEvent = (
  targetId: string,
  newId: () => string,
  now: () => Date,
): { id: string; kind: 'void'; voidsId: string; scannedAt: string } => ({
  id: newId(),
  kind: 'void',
  voidsId: targetId,
  scannedAt: now().toISOString(),
});

const CODES: Record<string, string> = {
  VOID_TARGET_NOT_FOUND: 'العدّة غير موجودة',
  VOID_TARGET_INVALID: 'لا يمكن إبطال هذه العدّة',
  ALREADY_VOIDED: 'العدّة مُبطَلة سابقاً',
  TASK_NOT_RUNNING: 'المهمة ليست قيد التنفيذ',
  FORBIDDEN: 'لا تملك صلاحية الإبطال',
  NETWORK: 'لا اتصال بالخادم، حاول مرة أخرى',
};
export const voidErrorMessage = (code: string | null | undefined): string =>
  (code && CODES[code]) || 'تعذّر الإبطال';

// يعيد رسالة الخطأ أو null عند النجاح. Returns an error message, or null on success.
export const voidMyCount = async (
  api: VoidTransport,
  taskId: string,
  event: ReturnType<typeof buildVoidEvent>,
): Promise<string | null> => {
  try {
    const results = await api.post<{ id: string; status: string; code?: string }[]>(
      `/tasks/${encodeURIComponent(taskId)}/scans`,
      { events: [event] },
    );
    const r = results.find((x) => x.id === event.id);
    if (!r) return voidErrorMessage(null);
    if (r.status === 'rejected') return voidErrorMessage(r.code);
    return null;
  } catch (e) {
    return voidErrorMessage(e instanceof ApiError ? e.code : null);
  }
};
