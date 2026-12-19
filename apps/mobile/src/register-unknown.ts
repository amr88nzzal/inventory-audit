import { createPendingItemSchema, FILE_MAX_BYTES } from '@inventory/shared';
import type { FilePurpose } from '@inventory/shared';
import type { ApiClient } from './api';
import { ApiError } from './api';

// تسجيل مادة غير معرّفة من الموبايل: نرفع الصورتين أولاً ثم ننشئ الطلب بمعرّفيهما. المعرّف المرفوع يُحفظ في `uploaded`
// فلا تُعاد صورة رُفعت عند إعادة المحاولة بعد فشل الإنشاء.
// Register an unknown item from mobile: upload both photos first, then create the request with their ids. An uploaded id is kept in
// `uploaded` so a retry after a failed create does not upload a photo twice.
export interface Photo {
  uri: string;
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
}
export interface RegisterInput {
  barcode: string;
  name: string;
  price: string;
  note: string;
  product: Photo | null;
  barcodePhoto: Photo | null;
  // سياق العدّ إن سُجّلت من مهمة جارية. Count context when registered from a running task.
  taskId?: string;
  locationId?: string | null;
  quantity?: string;
  unitName?: string;
  supplier?: string;
  category?: string;
  accountNo?: string;
}
export interface RegisterDeps {
  api: Pick<ApiClient, 'post' | 'upload'>;
  // يقرأ الصورة من مسارها المحلي كجسم قابل للإرسال. Reads the image from its local path as a sendable body.
  load: (uri: string) => Promise<{ content: unknown; size: number }>;
  // معرّفات ما رُفع سابقاً بمسار الصورة. Ids already uploaded, by photo path.
  uploaded: Map<string, string>;
}

const MESSAGES: Record<string, string> = {
  PENDING_EXISTS: 'هذا الباركود مسجَّل وينتظر المراجعة',
  ITEM_EXISTS: 'لهذا الباركود صنف معرّف أصلاً',
  INVALID_PHOTO: 'الصورة غير صالحة',
  PAYLOAD_TOO_LARGE: 'الصورة أكبر من 5 ميغابايت',
  FORBIDDEN: 'لا تملك صلاحية تسجيل المواد أو رفع الصور',
  NETWORK: 'لا اتصال بالخادم، حاول مرة أخرى',
};
// عند خطأ غير معروف نُظهر السبب التقني (الرمز والحالة أو نص الاستثناء) ليسهل تشخيصه من الجهاز.
// For an unknown failure we show the technical cause (code and status, or the exception text) so it can be diagnosed on the device.
export const registerErrorMessage = (e: unknown): string => {
  const base = 'تعذّر إرسال المادة';
  if (e instanceof ApiError) {
    const known = MESSAGES[e.code];
    if (known) return known;
    return `${base} (${e.code}${e.status ? ` ${e.status}` : ''}: ${e.message})`;
  }
  return e instanceof Error && e.message ? `${base} (${e.message})` : base;
};

const upload = async (deps: RegisterDeps, photo: Photo, purpose: FilePurpose): Promise<string> => {
  const known = deps.uploaded.get(photo.uri);
  if (known) return known;
  const file = await deps.load(photo.uri);
  if (file.size > FILE_MAX_BYTES) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'too large');
  const r = await deps.api.upload<{ id: string }>(
    `/files?purpose=${purpose}`,
    file.content,
    photo.mime,
  );
  deps.uploaded.set(photo.uri, r.id);
  return r.id;
};

// يعيد رسالة الخطأ أو null عند النجاح. Returns an error message, or null on success.
export const submitUnknownItem = async (
  deps: RegisterDeps,
  input: RegisterInput,
): Promise<string | null> => {
  const price = input.price.trim();
  const note = input.note.trim();
  const opt = (v: string | undefined) => (v?.trim() ? v.trim() : undefined);
  const parsed = createPendingItemSchema.safeParse({
    barcode: input.barcode,
    name: input.name,
    ...(price ? { price } : {}),
    ...(note ? { note } : {}),
    ...(opt(input.quantity) ? { quantity: opt(input.quantity) } : {}),
    ...(opt(input.unitName) ? { unitName: opt(input.unitName) } : {}),
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(input.locationId ? { locationId: input.locationId } : {}),
    ...(opt(input.supplier) ? { supplier: opt(input.supplier) } : {}),
    ...(opt(input.category) ? { category: opt(input.category) } : {}),
    ...(opt(input.accountNo) ? { accountNo: opt(input.accountNo) } : {}),
  });
  if (!parsed.success) return 'تحقق من الاسم والسعر (أرقام موجبة)';
  try {
    const productPhotoId = input.product
      ? await upload(deps, input.product, 'product_photo')
      : undefined;
    const barcodePhotoId = input.barcodePhoto
      ? await upload(deps, input.barcodePhoto, 'barcode_photo')
      : undefined;
    await deps.api.post('/pending-items', {
      ...parsed.data,
      ...(productPhotoId ? { productPhotoId } : {}),
      ...(barcodePhotoId ? { barcodePhotoId } : {}),
    });
    return null;
  } catch (e) {
    return registerErrorMessage(e);
  }
};
