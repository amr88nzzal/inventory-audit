import { FILE_MAX_BYTES, scanEventSchema } from '@inventory/shared';
import type { ApiClient } from './api';
import { ApiError } from './api';
import { manualBarcode } from './recent-scans';
import type { Photo } from './register-unknown';
import { parseQuantity } from './scan-events';

// تسجيل كمية تالفة من الموبايل: نرفع الصورة (إلزامية) ثم نرسل حدث `damaged` مباشرة. لا يدخل الطابور لأن الصورة
// تحتاج اتصالاً؛ وإعادة المحاولة بعد فشل الإرسال لا ترفع الصورة مرتين (`uploaded`) ولا تكرّر الحدث (`eventId`).
// Record a damaged quantity from mobile: upload the (mandatory) photo, then send a `damaged` event right away. It skips the
// queue because the photo needs a connection; a retry after a failed send neither re-uploads the photo (`uploaded`) nor duplicates the event (`eventId`).
export interface DamagedInput {
  taskId: string;
  barcode: string;
  quantity: string;
  photo: Photo | null;
  eventId: string;
  now: number;
  locationId?: string;
}
export interface DamagedDeps {
  api: Pick<ApiClient, 'post' | 'upload'>;
  load: (uri: string) => Promise<{ content: unknown; size: number }>;
  uploaded: Map<string, string>;
}

const MESSAGES: Record<string, string> = {
  INVALID_PHOTO: 'الصورة غير صالحة، التقطها من جديد',
  PAYLOAD_TOO_LARGE: 'الصورة أكبر من 5 ميغابايت',
  FORBIDDEN: 'لا تملك صلاحية رفع الصور',
  ITEM_NOT_IN_TASK: 'الصنف ليس ضمن نطاق هذه المهمة',
  ALREADY_VOIDED: 'السجل مُبطَل سابقاً',
  NETWORK: 'لا اتصال بالخادم، حاول مرة أخرى',
};
export const damagedErrorMessage = (e: unknown): string => {
  const base = 'تعذّر تسجيل التالف';
  if (e instanceof ApiError) {
    return MESSAGES[e.code] ?? `${base} (${e.code}${e.status ? ` ${e.status}` : ''})`;
  }
  return base;
};

// يعيد رسالة الخطأ أو null عند النجاح. Returns an error message, or null on success.
export const submitDamaged = async (
  deps: DamagedDeps,
  input: DamagedInput,
): Promise<string | null> => {
  const barcode = manualBarcode(input.barcode);
  if (!barcode) return 'باركود غير صالح: بلا مسافات وحتى 64 محرفاً';
  const quantity = parseQuantity(input.quantity);
  if (!quantity) return 'كمية غير صالحة';
  if (!input.photo) return 'صورة التلف إلزامية';
  try {
    let photoFileId = deps.uploaded.get(input.photo.uri);
    if (!photoFileId) {
      const file = await deps.load(input.photo.uri);
      if (file.size > FILE_MAX_BYTES) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'too large');
      const up = await deps.api.upload<{ id: string }>(
        '/files?purpose=damage_photo',
        file.content,
        input.photo.mime,
      );
      photoFileId = up.id;
      deps.uploaded.set(input.photo.uri, photoFileId);
    }
    const parsed = scanEventSchema.safeParse({
      id: input.eventId,
      kind: 'damaged',
      barcode,
      quantity,
      photoFileId,
      scannedAt: new Date(input.now).toISOString(),
      ...(input.locationId ? { locationId: input.locationId } : {}),
    });
    if (!parsed.success) return 'تحقق من الباركود والكمية';
    const rows = await deps.api.post<{ id: string; status: string; code?: string }[]>(
      `/tasks/${input.taskId}/scans`,
      { events: [parsed.data] },
    );
    const row = rows.find((r) => r.id === input.eventId);
    if (!row) return damagedErrorMessage(new ApiError(502, 'BAD_RESPONSE', ''));
    if (row.status === 'rejected')
      return damagedErrorMessage(new ApiError(422, row.code ?? 'REJECTED', ''));
    return null;
  } catch (e) {
    return damagedErrorMessage(e);
  }
};
