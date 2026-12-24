import { POS_MAX_COUNT_LINES } from '@inventory/shared';
import type { PosCountPayload, PosCountSendView } from '@inventory/shared';
import type { Transaction } from 'kysely';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';
import { closedCount, closedTask } from '../tasks';
import { clientOf, loadConnection, logRun } from './service';
import type { Actor, PosSyncDeps } from './service';

// إرسال نتائج مهمة مغلقة إلى نقطة البيع: تصير هناك جلسة جرد مفتوحة، ولا يتغير رصيد حتى يعتمدها مديرها.
// يُرسَل المعدود ووقته لا الفرق، لأن نقطة البيع تقارنه برصيدها لحظة العدّ، والبيع مستمر بعد لقطتنا.
// Sending a closed task's results to the POS: they become an open count session there and no stock changes until its
// manager approves. The counted quantity and its time are sent, not the variance: the POS compares with its own
// balance at the moment of counting, since selling went on after our snapshot.

type Trx = Transaction<Database>;

const loadSend = (trx: Trx, taskId: string) =>
  trx
    .selectFrom('pos_count_sends as s')
    .leftJoin('users as u', 'u.id', 's.sent_by')
    .selectAll('s')
    .select('u.display_name as sender')
    .where('s.task_id', '=', taskId)
    .executeTakeFirst();

const toView = (
  available: boolean,
  row: Awaited<ReturnType<typeof loadSend>>,
): PosCountSendView => ({
  available,
  status: row?.status ?? null,
  documentNumber: row?.document_number ?? null,
  sentAt: row?.sent_at ? new Date(row.sent_at).toISOString() : null,
  sentBy: row?.sender ?? null,
  items: row?.items ?? 0,
  skipped: row?.skipped ?? [],
});

// جلسة ما زالت مفتوحة عندنا: نسأل نقطة البيع عن حالتها ونحفظها.
// A session we still hold as open: ask the POS for its state and save it.
const refresh = async (deps: PosSyncDeps, actor: Actor, taskId: string): Promise<void> => {
  const sent = await withTenant(deps.db, actor, ({ trx }) => loadSend(trx, taskId));
  if (sent?.status !== 'open') return;
  const { client } = await clientOf(deps, actor);
  const now = await client.countStatus(sent.session_id);
  if (now.status === 'open') return;
  await withTenant(deps.db, actor, async ({ trx }) => {
    await trx
      .updateTable('pos_count_sends')
      .set({ status: now.status, document_number: now.documentNumber, updated_at: new Date() })
      .where('task_id', '=', taskId)
      .where('session_id', '=', sent.session_id)
      .execute();
  });
};

export const getCountSend = async (
  deps: PosSyncDeps,
  actor: Actor,
  taskId: string,
): Promise<PosCountSendView> => {
  const read = () =>
    withTenant(deps.db, actor, async ({ trx }) => {
      const task = await closedTask(trx, actor, taskId);
      const link = await trx
        .selectFrom('pos_entity_links')
        .select('id')
        .where('entity_type', '=', 'warehouse')
        .where('local_id', '=', task.warehouse_id)
        .executeTakeFirst();
      const available = link !== undefined && (await loadConnection(trx))?.enabled === true;
      return toView(available, await loadSend(trx, taskId));
    });
  const view = await read();
  if (!view.available || view.status !== 'open') return view;
  try {
    await refresh(deps, actor, taskId);
  } catch (err) {
    // نقطة البيع غير متاحة: نعرض آخر حالة معروفة. The POS is unreachable: show the last known state.
    if (err instanceof AppError) return view;
    throw err;
  }
  return read();
};

interface Prepared {
  payload: PosCountPayload;
  // اسم كل صنف أُرسل بمعرّفه هناك. The name of each sent item, by its id over there.
  names: Map<string, string>;
  unlinked: string[];
}

const prepare = (deps: PosSyncDeps, actor: Actor, taskId: string): Promise<Prepared | null> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await closedCount(trx, actor, taskId);
    const links = await trx
      .selectFrom('pos_entity_links')
      .select(['entity_type', 'external_id', 'local_id'])
      .where('entity_type', 'in', ['warehouse', 'item'])
      .where('local_id', 'is not', null)
      // عند تعدد الروابط لصف محلي واحد يغلب الأحدث. With several links to one local row, the newest wins.
      .orderBy('last_synced_at')
      .execute();
    const externalOf = new Map(links.map((l) => [`${l.entity_type}:${l.local_id}`, l.external_id]));
    const warehouseId = externalOf.get(`warehouse:${task.warehouseId}`);
    if (!warehouseId)
      throw new AppError(
        'POS_WAREHOUSE_UNLINKED',
        400,
        'مستودع المهمة غير مربوط بنقطة البيع؛ زامِن الكتالوج أولاً',
      );
    const names = new Map<string, string>();
    const unlinked: string[] = [];
    const lines: PosCountPayload['lines'] = [];
    for (const l of task.lines) {
      const external = externalOf.get(`item:${l.itemId}`);
      if (!external) {
        unlinked.push(l.name);
        continue;
      }
      const [itemId, variantId = null] = external.split(':') as [string, string?];
      names.set(external, l.name);
      lines.push({
        itemId,
        variantId,
        quantityBase: l.counted,
        countedAt: l.countedAt.toISOString(),
        countedBy: l.countedBy.slice(0, 200),
      });
    }
    if (lines.length === 0)
      throw new AppError(
        'POS_NOTHING_TO_SEND',
        409,
        'لا صنف معدود في هذه المهمة مربوط بنقطة البيع؛ زامِن الكتالوج أولاً',
      );
    if (lines.length > POS_MAX_COUNT_LINES)
      throw new AppError(
        'POS_COUNT_TOO_LARGE',
        409,
        `الجرد أكبر من حد الإرسال الواحد (${POS_MAX_COUNT_LINES} صنف)؛ قسّمه على أكثر من مهمة`,
      );

    await trx
      .insertInto('pos_count_sends')
      .values({
        task_id: taskId,
        company_id: actor.companyId,
        session_id: newId(),
        document_number: null,
        sent_at: null,
        sent_by: actor.userId,
      })
      .onConflict((oc) => oc.column('task_id').doNothing())
      .execute();
    const row = await trx
      .selectFrom('pos_count_sends')
      .select(['session_id', 'status'])
      .where('task_id', '=', taskId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    // وصلت سابقاً ولم تُلغَ هناك: لا إرسال ثانٍ. Already delivered and not cancelled over there: nothing to send again.
    if (row.status === 'open' || row.status === 'closed') return null;
    let sessionId = row.session_id;
    if (row.status === 'cancelled') {
      sessionId = newId();
      await trx
        .updateTable('pos_count_sends')
        .set({ session_id: sessionId, status: 'pending', updated_at: new Date() })
        .where('task_id', '=', taskId)
        .execute();
    }
    const sender = await trx
      .selectFrom('users')
      .select('display_name')
      .where('id', '=', actor.userId)
      .executeTakeFirstOrThrow();
    return {
      payload: {
        id: sessionId,
        warehouseId,
        name: `جرد #${task.taskNo} ${task.title}`.slice(0, 100).trim(),
        sentBy: sender.display_name.slice(0, 200),
        partial: task.partial,
        lines,
      },
      names,
      unlinked,
    };
  });

export const sendCount = async (
  deps: PosSyncDeps,
  actor: Actor,
  taskId: string,
): Promise<PosCountSendView> => {
  const startedAt = new Date();
  // المهمة أولاً: خارج النطاق أو غير مغلقة ليس خطأ ربط يُسجَّل.
  // The task first: out of scope or not closed is not a link failure to be logged.
  await withTenant(deps.db, actor, ({ trx }) => closedTask(trx, actor, taskId));
  try {
    const { client } = await clientOf(deps, actor);
    // قد يكون مدير نقطة البيع ألغى الجلسة، فيجوز إرسال جديد. The POS manager may have cancelled it, allowing a new send.
    await refresh(deps, actor, taskId);
    const prepared = await prepare(deps, actor, taskId);
    if (prepared) {
      const { payload, names, unlinked } = prepared;
      const result = await client.sendCount(payload);
      const refused = result.skipped.map((s) => {
        const external = s.variantId ? `${s.itemId}:${s.variantId}` : s.itemId;
        return names.get(external) ?? external;
      });
      const items = payload.lines.length - refused.length;
      await withTenant(deps.db, actor, async ({ trx }) => {
        await trx
          .updateTable('pos_count_sends')
          .set({
            status: result.status,
            document_number: result.documentNumber,
            items,
            skipped: JSON.stringify([...unlinked, ...refused]),
            sent_at: new Date(),
            sent_by: actor.userId,
            updated_at: new Date(),
          })
          .where('task_id', '=', taskId)
          .where('session_id', '=', payload.id)
          .execute();
        await recordAudit(trx, actor, {
          action: 'pos.send_counts',
          entityType: 'audit_task',
          entityId: taskId,
          details: { items, skipped: unlinked.length + refused.length, sessionId: payload.id },
        });
      });
      await logRun(
        deps,
        actor,
        'counts',
        'ok',
        { items, skipped: unlinked.length + refused.length },
        null,
        startedAt,
      );
    }
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'فشل إرسال نتائج الجرد إلى نقطة البيع';
    await logRun(deps, actor, 'counts', 'failed', null, message, startedAt).catch(() => undefined);
    throw err;
  }
  return withTenant(deps.db, actor, async ({ trx }) => toView(true, await loadSend(trx, taskId)));
};
