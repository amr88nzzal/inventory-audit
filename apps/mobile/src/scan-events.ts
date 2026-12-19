import { evaluateQuantity } from '@inventory/shared';
import type { QueuedOp } from '@inventory/shared';
import { ApiError } from './api';

// أحداث المسح: تحويل عملية الطابور إلى حدث للخادم وإرساله. معرّف العملية هو معرّف الحدث (UUID)،
// فإعادة الإرسال بعد انقطاع أو إغلاق التطبيق لا تُكرّر العدّ.
// Scan events: turn a queue op into a server event and send it. The op id is the event id (a UUID),
// so a resend after a drop or an app restart never double-counts.
export interface ScanPayload {
  taskId: string;
  barcode: string;
  // نص عشري موجب. A positive decimal string.
  quantity: string;
  scannedAt: string;
  locationId?: string;
  unitId?: string;
  // ملاحظة اختيارية على السطر. An optional note on the line.
  note?: string;
}
export const SCAN_KIND = 'scan';

export const buildScanOp = (input: {
  id: string;
  taskId: string;
  barcode: string;
  quantity: string;
  now: number;
  locationId?: string;
  unitId?: string;
  note?: string;
}): { id: string; kind: string; payload: ScanPayload } => ({
  id: input.id,
  kind: SCAN_KIND,
  payload: {
    taskId: input.taskId,
    barcode: input.barcode,
    quantity: input.quantity,
    scannedAt: new Date(input.now).toISOString(),
    ...(input.locationId ? { locationId: input.locationId } : {}),
    ...(input.unitId ? { unitId: input.unitId } : {}),
    ...(input.note ? { note: input.note } : {}),
  },
});

// كمية موجبة أو تعبير حسابي (6*24) بأرقام عربية/فارسية/غربية؛ يعيد الناتج نصاً عشرياً يطابق
// مخطط الخادم (حتى 14 رقماً صحيحاً و6 منازل، تقريب 6 لا 4 كما في القديم)، وnull لما لا يصلح.
// تغيّر مقصود عن السابق: كان يقبل رقماً صرفاً حتى 12 رقماً و3 منازل فقط ويرفض ما زاد؛
// الآن التعبيرات مقبولة والمنازل حتى 6 (وما زاد يُقرَّب لا يُرفض).
// A positive quantity or an arithmetic expression (6*24) in Arabic/Persian/Western digits;
// returns the result as a decimal string matching the server schema (up to 14 integer digits
// and 6 decimals, rounded to 6 not the old system's 4), null for anything invalid.
// Intentional change: previously a plain number only, up to 12 digits and 3 decimals, rejecting
// more; now expressions are accepted and decimals go to 6 (extra places are rounded, not rejected).
export const parseQuantity = (text: string): string | null => evaluateQuantity(text);

// ملاحظة السطر: فراغ = بلا ملاحظة، وإلا 1–200 محرفاً؛ null إن زادت عن الحد.
// Line note: blank = no note, else 1–200 chars; null when over the limit.
export const NOTE_MAX = 200;
export const parseNote = (text: string): string | null | undefined => {
  const t = text.trim();
  if (!t) return undefined;
  return t.length > NOTE_MAX ? null : t;
};

interface ScanResultRow {
  id: string;
  status: 'created' | 'duplicate' | 'rejected';
  code?: string;
  message?: string;
}
export interface ScanTransport {
  post: <T>(path: string, body: unknown) => Promise<T>;
}

// المقبول أو المكرر = تم. المرفوض منطقياً يُرمى كخطأ 422 فيُركَن كفاشل ولا يُعاد تلقائياً.
// created/duplicate = done. A logical rejection is thrown as 422 so it is parked as failed, never retried automatically.
export const sendScanOp = async (api: ScanTransport, op: QueuedOp): Promise<void> => {
  const p = op.payload as ScanPayload;
  const rows = await api.post<ScanResultRow[]>(`/tasks/${p.taskId}/scans`, {
    events: [
      {
        id: op.id,
        kind: 'count',
        barcode: p.barcode,
        quantity: p.quantity,
        scannedAt: p.scannedAt,
        ...(p.locationId ? { locationId: p.locationId } : {}),
        ...(p.unitId ? { unitId: p.unitId } : {}),
        ...(p.note ? { note: p.note } : {}),
      },
    ],
  });
  const row = rows.find((r) => r.id === op.id);
  if (!row) throw new ApiError(502, 'BAD_RESPONSE', 'Missing result for the event');
  if (row.status === 'rejected')
    throw new ApiError(422, row.code ?? 'REJECTED', row.message ?? 'Rejected');
};
