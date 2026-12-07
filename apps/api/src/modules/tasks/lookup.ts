import { BARCODE_PATTERN, escapeLike, inScope, searchTerms } from '@inventory/shared';
import { sql } from 'kysely';
import { withTenant } from '../../db';
import { AppError } from '../../errors';
import { loadVisible } from './service';
import type { Actor, TaskDeps } from './service';

export interface BarcodeLookup {
  barcode: string;
  found: boolean;
  item: {
    id: string;
    name: string;
    sku: string | null;
    baseUnit: string;
    units: { id: string; name: string; factor: string }[];
  } | null;
  /** عدّات المستخدم نفسه لهذا الصنف في المهمة (دون المُبطَلة) بوحدة الأساس. The caller's own active counts of this item in the task, in base units. */
  mine: { entries: number; baseQuantity: string };
  /** الصنف عليه إعادة عدّ لمراجع آخر فلا يعدّه هذا المستخدم. The item is under recount by another reviewer, so this user cannot count it. */
  restricted: boolean;
  /** الصنف خارج نطاق المهمة (فئة/مورّد) فلن يُقبل عدّه. The item is outside the task scope (category/supplier), so counting it will be rejected. */
  outOfScope: boolean;
}

// بحث قبل التسجيل لبطاقة الصنف في شاشة العدّ: الاسم والوحدات وما عدّه المستخدم سابقاً.
// لا يكشف عدّات الآخرين ولا الرصيد النظري، فيصلح للعدّ الأعمى.
// A pre-save lookup for the count screen's item card: name, units and what this user already counted.
// It never reveals other people's counts or the theoretical balance, so it is safe for blind counts.
export const lookupBarcode = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  barcode: string,
): Promise<BarcodeLookup> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    if (!BARCODE_PATTERN.test(barcode)) throw new AppError('NOT_FOUND', 404, 'Barcode not valid');
    const task = await loadVisible(trx, actor, taskId, false);
    const item = await trx
      .selectFrom('items')
      .select(['id', 'name', 'sku', 'base_unit', 'category', 'supplier'])
      .where((eb) =>
        eb.or([
          eb('barcode', '=', barcode),
          eb(
            'id',
            'in',
            eb
              .selectFrom('item_barcodes')
              .select('item_id')
              .where('barcode', '=', barcode)
              .where('deleted_at', 'is', null),
          ),
        ]),
      )
      .where('deleted_at', 'is', null)
      .where('active', '=', true)
      .executeTakeFirst();
    if (!item)
      return {
        barcode,
        found: false,
        item: null,
        mine: { entries: 0, baseQuantity: '0' },
        restricted: false,
        outOfScope: false,
      };

    const units = await trx
      .selectFrom('item_units')
      .select(['id', 'name', 'factor'])
      .where('item_id', '=', item.id)
      .orderBy('factor')
      .orderBy('id')
      .execute();
    const mine = await trx
      .selectFrom('audit_records as r')
      .where('r.task_id', '=', taskId)
      .where('r.user_id', '=', actor.userId)
      .where('r.item_id', '=', item.id)
      .where('r.kind', '=', 'count')
      .where((eb) =>
        eb.not(
          eb.exists(
            eb.selectFrom('audit_records as v').select('v.id').whereRef('v.voids_id', '=', 'r.id'),
          ),
        ),
      )
      .select([
        sql<string>`count(*)`.as('n'),
        sql<string>`coalesce(sum(r.base_quantity), 0)::text`.as('q'),
      ])
      .executeTakeFirstOrThrow();
    const rc = await trx
      .selectFrom('audit_recounts')
      .select('assignee_id')
      .where('task_id', '=', taskId)
      .where('item_id', '=', item.id)
      .orderBy('round', 'desc')
      .limit(1)
      .executeTakeFirst();

    return {
      barcode,
      found: true,
      item: {
        id: item.id,
        name: item.name,
        sku: item.sku,
        baseUnit: item.base_unit,
        units,
      },
      mine: { entries: Number(mine.n), baseQuantity: mine.q },
      restricted: Boolean(rc && rc.assignee_id !== actor.userId),
      outOfScope: !inScope(
        { categories: task.scope_categories, suppliers: task.scope_suppliers },
        { category: item.category, supplier: item.supplier },
      ),
    };
  });

export interface ItemHit {
  id: string;
  barcode: string;
  sku: string | null;
  name: string;
  baseUnit: string;
}

const SEARCH_LIMIT = 15;
const SEARCH_MIN = 2;

// بحث يدوي عن صنف حين يكون الباركود تالفاً أو غير مقروء: بالاسم أو الرمز أو أي جزء من الباركود (كل كلمة تُطابق).
// للعدّاد المسند فقط ولا يحتاج `inventory.item.read`؛ لا يكشف أرصدة ولا عدّات.
// Manual item search for a damaged or unreadable barcode: by name, SKU or any part of the barcode (every word must match).
// Assigned counters only, no `inventory.item.read` needed; it reveals no balances or counts.
export const searchItemsForCount = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  text: string,
): Promise<ItemHit[]> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    await loadVisible(trx, actor, taskId, false);
    const words = searchTerms(text);
    // بحث قصير جداً يعيد كل الأصناف تقريباً: نرفضه بقائمة فارغة. A too-short search matches nearly everything: answer with an empty list.
    if (words.length === 0 || words.join('').length < SEARCH_MIN) return [];
    let q = trx
      .selectFrom('items')
      .select(['id', 'barcode', 'sku', 'name', 'base_unit'])
      .where('deleted_at', 'is', null)
      .where('active', '=', true);
    for (const w of words)
      q = q.where(sql<boolean>`search_text LIKE ${`%${escapeLike(w)}%`} ESCAPE '\\'`);
    const rows = await q.orderBy('name').orderBy('id').limit(SEARCH_LIMIT).execute();
    return rows.map((r) => ({
      id: r.id,
      barcode: r.barcode,
      sku: r.sku,
      name: r.name,
      baseUnit: r.base_unit,
    }));
  });
