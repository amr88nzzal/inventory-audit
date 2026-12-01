import { BARCODE_PATTERN } from '@inventory/shared';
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
    await loadVisible(trx, actor, taskId, false);
    const item = await trx
      .selectFrom('items')
      .select(['id', 'name', 'sku', 'base_unit'])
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
    };
  });
