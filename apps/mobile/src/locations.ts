import type { QueueStorage } from './sync';

// الموقع الحالي للمدقق: يُختار مرة فيُسجَّل عليه كل مسح بعده. اختياري: غياب الصلاحية أو المواقع يعني العمل بلا موقع.
// The auditor's current location: picked once, every later scan is recorded against it. Optional: no permission or no locations means working without one.
export interface Loc {
  id: string;
  code: string;
  name: string;
}
export interface LocationTransport {
  get: <T>(path: string) => Promise<T>;
}

// أي فشل (صلاحية 403 أو شبكة) يعني قائمة فارغة فيتابع المدقق بلا موقع بدل أن يتعطل.
// Any failure (a 403 or the network) means an empty list, so the auditor carries on without a location instead of being blocked.
export const loadLocations = async (
  api: LocationTransport,
  warehouseId: string,
): Promise<Loc[]> => {
  try {
    const rows = await api.get<(Loc & { active: boolean })[]>(
      `/warehouses/${encodeURIComponent(warehouseId)}/locations`,
    );
    return rows.filter((r) => r.active).map((r) => ({ id: r.id, code: r.code, name: r.name }));
  } catch {
    return [];
  }
};

export const locationLabel = (l: Loc): string => `${l.code} · ${l.name}`;

const keyFor = (taskId: string): string => `inventory.location.${taskId}`;

// يحفظ اختيار المدقق لكل مهمة؛ null يعني «بلا موقع». Saved per task; null means "no location".
export const saveLocation = (
  storage: QueueStorage,
  taskId: string,
  locationId: string | null,
): Promise<void> => storage.setItem(keyFor(taskId), locationId ?? '');

// لا يُعاد إلا موقع ما زال موجوداً في القائمة (قد يُحذف أو يُعطَّل). Only returns a location that still exists in the list (it may have been deleted or disabled).
export const loadSavedLocation = async (
  storage: QueueStorage,
  taskId: string,
  available: readonly Loc[],
): Promise<string | null> => {
  const id = await storage.getItem(keyFor(taskId));
  return id && available.some((l) => l.id === id) ? id : null;
};
