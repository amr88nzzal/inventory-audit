import type { TaskScope } from '@inventory/shared';
import type { Actor, Trx } from './service';

// نطاق مهمة محمَّل كاملاً: فئات/موردون من صف المهمة، وقائمتا المواقع والأصناف من
// جدولي النطاق. القائمة الفارغة = بلا حصر (itemIds تصير null، وlocationIds فارغة).
// A fully loaded task scope: categories/suppliers from the task row, and the location
// and item lists from the scope tables. An empty list means no restriction (itemIds
// becomes null, locationIds stays empty).
export interface LoadedTaskScope extends TaskScope {
  itemIds: string[] | null;
  locationIds: string[];
}

export interface ScopeIds {
  locationIds: string[];
  itemIds: string[];
}

const emptyIds = (): ScopeIds => ({ locationIds: [], itemIds: [] });

// معرّفات نطاق عدة مهام دفعة واحدة (للقائمة). Scope ids for several tasks at once (for the list).
export const scopeIdsOf = async (trx: Trx, taskIds: string[]): Promise<Map<string, ScopeIds>> => {
  const out = new Map<string, ScopeIds>();
  if (taskIds.length === 0) return out;
  for (const id of taskIds) out.set(id, emptyIds());
  const locations = await trx
    .selectFrom('task_scope_locations')
    .select(['task_id', 'location_id'])
    .where('task_id', 'in', taskIds)
    .orderBy('location_id')
    .execute();
  for (const r of locations) out.get(r.task_id)?.locationIds.push(r.location_id);
  const items = await trx
    .selectFrom('task_scope_items')
    .select(['task_id', 'item_id'])
    .where('task_id', 'in', taskIds)
    .orderBy('item_id')
    .execute();
  for (const r of items) out.get(r.task_id)?.itemIds.push(r.item_id);
  return out;
};

// الدالة المساعدة الوحيدة لتحميل نطاق مهمة؛ تستعملها المسحات والبحث والأرصدة
// واستيراد الدورة والتقارير فلا يختلف الفرض بين مسار وآخر.
// The single helper that loads a task's scope; scans, lookup, balances, cycle import
// and reports all use it, so enforcement never differs between paths.
export const loadTaskScope = async (
  trx: Trx,
  task: { id: string; scope_categories: string[] | null; scope_suppliers: string[] | null },
): Promise<LoadedTaskScope> => {
  const ids = (await scopeIdsOf(trx, [task.id])).get(task.id) ?? emptyIds();
  return {
    categories: task.scope_categories,
    suppliers: task.scope_suppliers,
    itemIds: ids.itemIds.length > 0 ? ids.itemIds : null,
    locationIds: ids.locationIds,
  };
};

// استبدال جدولي النطاق ذرّياً داخل معاملة المستدعي (مسودة فقط، يتحقق منه المستدعي).
// Replacing both scope tables atomically inside the caller's transaction (draft only,
// which the caller checks).
export const replaceScopeLocations = async (
  trx: Trx,
  actor: Actor,
  taskId: string,
  locationIds: string[],
): Promise<void> => {
  await trx.deleteFrom('task_scope_locations').where('task_id', '=', taskId).execute();
  if (locationIds.length > 0)
    await trx
      .insertInto('task_scope_locations')
      .values(
        locationIds.map((location_id) => ({
          task_id: taskId,
          location_id,
          company_id: actor.companyId,
        })),
      )
      .execute();
};

export const replaceScopeItems = async (
  trx: Trx,
  actor: Actor,
  taskId: string,
  itemIds: string[],
): Promise<void> => {
  await trx.deleteFrom('task_scope_items').where('task_id', '=', taskId).execute();
  if (itemIds.length > 0)
    await trx
      .insertInto('task_scope_items')
      .values(itemIds.map((item_id) => ({ task_id: taskId, item_id, company_id: actor.companyId })))
      .execute();
};
