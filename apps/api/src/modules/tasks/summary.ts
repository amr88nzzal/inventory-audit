import { sql } from 'kysely';
import { withTenant } from '../../db';
import { scopeOf } from '../warehouses';
import type { Actor, TaskDeps } from './service';

export interface TaskSummary {
  counts: { draft: number; in_progress: number; closed: number; cancelled: number };
  /** مسودات حان موعد بدئها ولم تبدأ. Drafts whose start time has passed but never started. */
  dueToStart: number;
  inProgress: {
    id: string;
    taskNo: number;
    title: string;
    warehouseName: string;
    blindCount: boolean;
    startedAt: string | null;
    /** أصناف الرصيد النظري (قد تكون 0 إن لم يُرفع)؛ null في عدّ أعمى لغير حامل read_all.
     * Theoretical-balance items (0 when none was uploaded); null in a blind count without read_all. */
    balancesCount: number | null;
    /** أصناف عُدَّت فعلاً (دون الملغاة)؛ null حين يُخفى التقدم. Items actually counted (voids excluded); null when progress is hidden. */
    countedItems: number | null;
    /** معلّقة مرتبطة بالمهمة بانتظار المراجعة؛ لا يكشف رصيداً فيظهر للعدّاد أيضاً.
     * Pending registrations linked to the task awaiting review; reveals no balance, so counters see it too. */
    unknownPending: number;
    /** حجم قائمة أصناف النطاق، أو null بلا قائمة؛ يُخفى (null) في عدّ أعمى لغير read_all كالتقدم.
     * Size of the item-scope list, or null with no list; hidden (null) in a blind count without read_all, like progress. */
    scopeItemsCount: number | null;
  }[];
}

const SHOWN = 5;

// ملخص اللوحة بنفس قواعد الرؤية في القائمة: نطاق المستودعات، ومن لا يملك read_all لا يرى إلا ما أُسند إليه.
// Dashboard summary under the same visibility as the list: warehouse scope, and without read_all only assigned tasks.
export const taskSummary = (deps: TaskDeps, actor: Actor, seeAll: boolean): Promise<TaskSummary> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const scope = await scopeOf(trx, actor.userId);
    let q = trx.selectFrom('audit_tasks as t').where('t.deleted_at', 'is', null);
    if (scope) q = q.where('t.warehouse_id', 'in', scope);
    if (!seeAll)
      q = q.where(
        't.id',
        'in',
        trx
          .selectFrom('audit_task_assignees')
          .select('task_id')
          .where('user_id', '=', actor.userId),
      );

    const grouped = await q
      .select(['t.status', sql<string>`count(*)`.as('n')])
      .groupBy('t.status')
      .execute();
    const counts = { draft: 0, in_progress: 0, closed: 0, cancelled: 0 };
    for (const g of grouped) counts[g.status] = Number(g.n);

    const due = await q
      .where('t.status', '=', 'draft')
      .where('t.starts_at', '<=', new Date())
      .select(sql<string>`count(*)`.as('n'))
      .executeTakeFirstOrThrow();

    const running = await q
      .innerJoin('warehouses as w', 'w.id', 't.warehouse_id')
      .where('t.status', '=', 'in_progress')
      .select([
        't.id',
        't.task_no',
        't.title',
        'w.name as warehouse_name',
        't.blind_count',
        't.started_at',
        't.balances_count',
      ])
      .orderBy('t.started_at', 'desc')
      .orderBy('t.id')
      .limit(SHOWN)
      .execute();

    const ids = running.map((r) => r.id);
    const counted = new Map<string, number>();
    if (ids.length > 0) {
      const rows = await trx
        .selectFrom('audit_records as r')
        .where('r.task_id', 'in', ids)
        .where('r.kind', '=', 'count')
        .where('r.item_id', 'is not', null)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('audit_records as v')
                .select('v.id')
                .whereRef('v.voids_id', '=', 'r.id'),
            ),
          ),
        )
        .select(['r.task_id', sql<string>`count(distinct r.item_id)`.as('n')])
        .groupBy('r.task_id')
        .execute();
      for (const r of rows) counted.set(r.task_id, Number(r.n));
    }

    const pendingCounts = new Map<string, number>();
    const scopeCounts = new Map<string, number>();
    if (ids.length > 0) {
      const pendingRows = await trx
        .selectFrom('pending_items')
        .where('task_id', 'in', ids)
        .where('status', '=', 'pending')
        .where('deleted_at', 'is', null)
        .select(['task_id', sql<string>`count(*)`.as('n')])
        .groupBy('task_id')
        .execute();
      for (const r of pendingRows) if (r.task_id) pendingCounts.set(r.task_id, Number(r.n));
      const scopeRows = await trx
        .selectFrom('task_scope_items')
        .where('task_id', 'in', ids)
        .select(['task_id', sql<string>`count(*)`.as('n')])
        .groupBy('task_id')
        .execute();
      for (const r of scopeRows) scopeCounts.set(r.task_id, Number(r.n));
    }

    return {
      counts,
      dueToStart: Number(due.n),
      inProgress: running.map((r) => ({
        id: r.id,
        taskNo: r.task_no,
        title: r.title,
        warehouseName: r.warehouse_name,
        blindCount: r.blind_count,
        startedAt: r.started_at ? r.started_at.toISOString() : null,
        // العدّ الأعمى: من لا يرى النتائج لا يرى التقدم ولا حجم لقطة الرصيد أيضاً.
        // Blind count: whoever cannot see results sees neither progress nor the balance snapshot's size.
        balancesCount: r.blind_count && !seeAll ? null : r.balances_count,
        countedItems: r.blind_count && !seeAll ? null : (counted.get(r.id) ?? 0),
        unknownPending: pendingCounts.get(r.id) ?? 0,
        scopeItemsCount: r.blind_count && !seeAll ? null : (scopeCounts.get(r.id) ?? null),
      })),
    };
  });
