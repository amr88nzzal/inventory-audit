import type { ApiClient } from './api';
import { ApiError } from './api';
import { manualBarcode } from './recent-scans';

// بحث عن صنف وربط باركود مجهول به من الموبايل. البحث للعدّاد المسند (`inventory.task.scan`)؛ الربط يحتاج
// `inventory.item.update` فيظهر للعدّاد دون الصلاحية رسالة واضحة بدل فشل غامض.
// Search an item and link an unknown barcode to it from mobile. Search is for the assigned counter; linking needs
// `inventory.item.update`, so a counter without it gets a clear message instead of a vague failure.
export interface ItemHit {
  id: string;
  barcode: string;
  sku: string | null;
  name: string;
  baseUnit: string;
}

// أقل من حرفين لا يُرسَل أصلاً (الخادم يعيد قائمة فارغة). Under 2 chars is never sent (the server would answer empty).
export const SEARCH_MIN = 2;

export const searchItems = async (
  api: Pick<ApiClient, 'get'>,
  taskId: string,
  text: string,
): Promise<ItemHit[]> => {
  const q = text.trim();
  if (q.length < SEARCH_MIN) return [];
  return api.get<ItemHit[]>(`/tasks/${taskId}/item-search?q=${encodeURIComponent(q)}`);
};

const LINK_MESSAGES: Record<string, string> = {
  FORBIDDEN: 'لا تملك صلاحية ربط الباركودات، أبلغ المشرف',
  BARCODE_TAKEN: 'هذا الباركود مرتبط بصنف آخر',
  NOT_FOUND: 'الصنف غير موجود',
  NETWORK: 'لا اتصال بالخادم، حاول مرة أخرى',
};

// يعيد رسالة الخطأ أو null عند النجاح. Returns an error message, or null on success.
export const linkBarcodeToItem = async (
  api: Pick<ApiClient, 'post'>,
  itemId: string,
  rawBarcode: string,
): Promise<string | null> => {
  const barcode = manualBarcode(rawBarcode);
  if (!barcode) return 'باركود غير صالح: بلا مسافات وحتى 64 محرفاً';
  try {
    await api.post(`/items/${itemId}/barcodes`, { barcode });
    return null;
  } catch (e) {
    if (e instanceof ApiError)
      return LINK_MESSAGES[e.code] ?? `تعذّر الربط (${e.code}${e.status ? ` ${e.status}` : ''})`;
    return 'تعذّر الربط';
  }
};
