import { withTenant } from '../../db';
import type { Actor, TaskDeps } from './service';

export interface ScopeOptions {
  categories: string[];
  suppliers: string[];
}
const LIMIT = 500;

// القيم المتاحة لاختيار نطاق المهمة: فئات وموردو الأصناف الفعّالة غير المحذوفة، مرتبة (حتى 500 لكل قائمة).
// Values to pick a task scope from: categories and suppliers of live, active items, sorted (up to 500 each).
export const scopeOptions = (deps: TaskDeps, actor: Actor): Promise<ScopeOptions> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const distinct = async (col: 'category' | 'supplier'): Promise<string[]> =>
      (
        await trx
          .selectFrom('items')
          .select(col)
          .distinct()
          .where('deleted_at', 'is', null)
          .where('active', '=', true)
          .where(col, 'is not', null)
          .orderBy(col)
          .limit(LIMIT)
          .execute()
      ).map((r) => r[col] as string);
    return { categories: await distinct('category'), suppliers: await distinct('supplier') };
  });
