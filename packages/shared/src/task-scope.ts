import { z } from 'zod';

// نطاق المهمة حسب الفئة والمورّد (نصان حرّان في الصنف) وقائمة أصناف صريحة ومواقع.
// null/فارغ/غياب = بلا حصر. Task scope by category and supplier (free text on the
// item), an explicit item list, and locations. null/empty/absent = no restriction.
export const SCOPE_MAX_VALUES = 50;
const valueSchema = z.string().trim().min(1).max(120);
export const scopeListSchema = z
  .array(valueSchema)
  .min(1)
  .max(SCOPE_MAX_VALUES)
  .refine((l) => new Set(l).size === l.length, { message: 'Duplicate scope values' });

// قائمة معرّفات نطاق (مواقع أو أصناف): حتى 500، بلا تكرار؛ الفارغة تعني مسح الحصر.
// A scope id list (locations or items): up to 500, no duplicates; empty clears the restriction.
export const SCOPE_MAX_IDS = 500;
export const scopeIdListSchema = z
  .array(z.uuid())
  .max(SCOPE_MAX_IDS)
  .refine((l) => new Set(l).size === l.length, { message: 'Duplicate scope ids' });

export interface TaskScope {
  categories: readonly string[] | null;
  suppliers: readonly string[] | null;
  /** قائمة أصناف صريحة؛ غيابها أو فراغها = بلا حصر. Explicit item list; absent or empty = no restriction. */
  itemIds?: readonly string[] | null;
}
export interface ScopedItem {
  category: string | null;
  supplier: string | null;
  /** معرّف الصنف لقائمة الأصناف الصريحة؛ غيابه لا يطابق قائمة. Item id for the explicit list; absent never matches a list. */
  id?: string | null;
}

export const hasScope = (s: TaskScope): boolean =>
  s.categories !== null ||
  s.suppliers !== null ||
  (s.itemIds !== null && s.itemIds !== undefined && s.itemIds.length > 0);

// الصنف داخل النطاق إن طابق قائمة الفئات (إن وُجدت) وقائمة الموردين (إن وُجدت)
// وقائمة الأصناف الصريحة (إن وُجدت غير فارغة). صنف بلا فئة لا يطابق قائمة فئات،
// وصنف بلا معرّف لا يطابق قائمة أصناف.
// An item is in scope when it matches the category list (if any), the supplier list
// (if any) and the explicit item list (if present and non-empty). An item without a
// category never matches a category list; an item without an id never matches an item list.
export const inScope = (s: TaskScope, item: ScopedItem): boolean =>
  (s.categories === null || (item.category !== null && s.categories.includes(item.category))) &&
  (s.suppliers === null || (item.supplier !== null && s.suppliers.includes(item.supplier))) &&
  (!s.itemIds || s.itemIds.length === 0 || (item.id != null && s.itemIds.includes(item.id)));

// نطاق المواقع: قائمة فارغة أو غائبة = بلا حصر؛ وإن وُجد حصر فالمسح بلا موقع أو
// بموقع خارجها خارج النطاق. Location scope: an empty or absent list means no
// restriction; with a restriction, a scan with no location or one outside it is out of scope.
export const locationInScope = (
  scopeLocationIds: readonly string[] | null | undefined,
  locationId: string | null | undefined,
): boolean =>
  !scopeLocationIds ||
  scopeLocationIds.length === 0 ||
  (locationId != null && scopeLocationIds.includes(locationId));
