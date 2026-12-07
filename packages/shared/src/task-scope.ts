import { z } from 'zod';

// نطاق المهمة حسب الفئة والمورّد (نصان حرّان في الصنف). null/فارغ = بلا حصر.
// Task scope by category and supplier (free text on the item). null/empty = no restriction.
export const SCOPE_MAX_VALUES = 50;
const valueSchema = z.string().trim().min(1).max(120);
export const scopeListSchema = z
  .array(valueSchema)
  .min(1)
  .max(SCOPE_MAX_VALUES)
  .refine((l) => new Set(l).size === l.length, { message: 'Duplicate scope values' });

export interface TaskScope {
  categories: readonly string[] | null;
  suppliers: readonly string[] | null;
}
export interface ScopedItem {
  category: string | null;
  supplier: string | null;
}

export const hasScope = (s: TaskScope): boolean => s.categories !== null || s.suppliers !== null;

// الصنف داخل النطاق إن طابق قائمة الفئات (إن وُجدت) وقائمة الموردين (إن وُجدت). صنف بلا فئة لا يطابق قائمة فئات.
// An item is in scope when it matches the category list (if any) and the supplier list (if any). An item without a category never matches a category list.
export const inScope = (s: TaskScope, item: ScopedItem): boolean =>
  (s.categories === null || (item.category !== null && s.categories.includes(item.category))) &&
  (s.suppliers === null || (item.supplier !== null && s.suppliers.includes(item.supplier)));
