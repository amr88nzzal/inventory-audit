import { requiresVarianceApproval } from '@inventory/shared';
import type { ApproveVarianceInput } from '@inventory/shared';
import Decimal from 'decimal.js';
import { withTenant } from '../../db';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';
import { readThreshold } from '../variance';
import { frozenReport, liveReport } from './results';
import type { Report } from './results';
import { loadVisible } from './service';
import type { Actor, TaskDeps, Trx } from './service';

export interface ApprovalItem {
  itemId: string;
  barcode: string;
  name: string;
  baseUnit: string;
  difference: string;
  unitPrice: string;
  // قيمة الفرق بالمطلق. The absolute value of the variance.
  value: string;
  // معتمد = اعتماد قائم بالفرق الحالي نفسه. Approved = an approval exists for the current difference.
  approved: boolean;
  reasonId: string | null;
  reasonName: string | null;
  note: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
}
export interface ApprovalsView {
  // null = الاعتماد معطَّل لهذه الشركة. null = approval is off for this company.
  threshold: string | null;
  items: ApprovalItem[];
}

// الأصناف التي يستوجب فرقها اعتماداً مع حالة اعتمادها. الاعتماد بفرق قديم (تغيّر بإعادة عدّ) لا يُحتسب.
// The items whose variance needs approval, with their approval state. An approval for an older difference (changed by a recount) does not count.
export const approvalsFor = async (
  trx: Trx,
  taskId: string,
  report: Report,
): Promise<ApprovalsView> => {
  const threshold = await readThreshold(trx);
  if (threshold === null) return { threshold, items: [] };
  const changed = report.rows.filter((r) => !new Decimal(r.difference).isZero());
  const ids = changed.map((r) => r.itemId);
  const prices = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 1000) {
    const found = await trx
      .selectFrom('items')
      .select(['id', 'price'])
      .where('id', 'in', ids.slice(i, i + 1000))
      .execute();
    for (const f of found) if (f.price !== null) prices.set(f.id, f.price);
  }
  const needing = changed.filter((r) =>
    requiresVarianceApproval(r.difference, prices.get(r.itemId) ?? null, threshold),
  );
  if (needing.length === 0) return { threshold, items: [] };
  const approvals = new Map<
    string,
    {
      difference: string;
      reason_id: string;
      reason_name: string;
      note: string | null;
      approver: string;
      approved_at: Date | string;
    }
  >();
  const stored = await trx
    .selectFrom('audit_task_variance_approvals as a')
    .innerJoin('variance_reasons as r', 'r.id', 'a.reason_id')
    .innerJoin('users as u', 'u.id', 'a.approved_by')
    .select([
      'a.item_id',
      'a.difference',
      'a.reason_id',
      'r.name as reason_name',
      'a.note',
      'u.display_name as approver',
      'a.approved_at',
    ])
    .where(
      'a.item_id',
      'in',
      needing.map((r) => r.itemId),
    )
    .where('a.task_id', '=', taskId)
    .execute();
  for (const s of stored) approvals.set(s.item_id, s);
  return {
    threshold,
    items: needing.map((r) => {
      const price = prices.get(r.itemId) as string;
      const i = report.info.get(r.itemId);
      const ap = approvals.get(r.itemId);
      const valid = ap !== undefined && new Decimal(ap.difference).eq(r.difference);
      return {
        itemId: r.itemId,
        barcode: i?.barcode ?? '',
        name: i?.name ?? '',
        baseUnit: i?.base_unit ?? '',
        difference: r.difference,
        unitPrice: new Decimal(price).toFixed(),
        value: new Decimal(r.difference).times(price).abs().toFixed(),
        approved: valid,
        reasonId: valid ? ap.reason_id : null,
        reasonName: valid ? ap.reason_name : null,
        note: valid ? ap.note : null,
        approvedBy: valid ? ap.approver : null,
        approvedAt: valid ? new Date(ap.approved_at).toISOString() : null,
      };
    }),
  };
};

// بوابة الإغلاق: لا إغلاق وفي المهمة فرق كبير غير معتمد. The close gate: no closing while a large variance is unapproved.
export const assertVariancesApproved = async (
  trx: Trx,
  taskId: string,
  report: Report,
): Promise<void> => {
  const { items } = await approvalsFor(trx, taskId, report);
  const open = items.filter((i) => !i.approved).length;
  if (open > 0)
    throw new AppError(
      'VARIANCE_APPROVAL_REQUIRED',
      409,
      'Some large variances need a supervisor approval before closing',
      { unapproved: open },
    );
};

export const listVarianceApprovals = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
): Promise<ApprovalsView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    const report =
      task.status === 'closed' ? await frozenReport(trx, taskId) : await liveReport(trx, task, '0');
    return approvalsFor(trx, taskId, report);
  });

export const approveVariance = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  input: ApproveVarianceInput,
): Promise<ApprovalItem> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    if (task.status !== 'in_progress')
      throw new AppError('INVALID_TRANSITION', 409, `A ${task.status} task cannot be approved`, {
        from: task.status,
      });
    const reason = await trx
      .selectFrom('variance_reasons')
      .select('id')
      .where('id', '=', input.reasonId)
      .where('active', '=', true)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!reason)
      throw new AppError('INVALID_REASON', 400, 'The reason does not exist or is inactive');

    const report = await liveReport(trx, task, '0');
    const view = await approvalsFor(trx, taskId, report);
    const item = view.items.find((i) => i.itemId === input.itemId);
    // لا فرق كبير لهذا الصنف الآن: لا شيء يُعتمد. This item has no large variance now: nothing to approve.
    if (!item)
      throw new AppError(
        'APPROVAL_NOT_REQUIRED',
        409,
        'This item has no variance that needs approval',
      );
    await trx
      .insertInto('audit_task_variance_approvals')
      .values({
        task_id: taskId,
        item_id: input.itemId,
        company_id: actor.companyId,
        reason_id: input.reasonId,
        note: input.note ?? null,
        difference: item.difference,
        approved_by: actor.userId,
      })
      .onConflict((oc) =>
        oc.columns(['task_id', 'item_id']).doUpdateSet({
          reason_id: input.reasonId,
          note: input.note ?? null,
          difference: item.difference,
          approved_by: actor.userId,
          approved_at: new Date(),
        }),
      )
      .execute();
    await recordAudit(trx, actor, {
      action: 'task.variance_approve',
      entityType: 'task',
      entityId: taskId,
      details: {
        taskNo: task.task_no,
        itemId: input.itemId,
        reasonId: input.reasonId,
        difference: item.difference,
        value: item.value,
      },
    });
    const after = await approvalsFor(trx, taskId, report);
    return after.items.find((i) => i.itemId === input.itemId) as ApprovalItem;
  });
