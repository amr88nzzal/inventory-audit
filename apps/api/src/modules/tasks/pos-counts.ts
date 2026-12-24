import { AppError } from '../../errors';
import { countedScans, frozenReport } from './results';
import { loadVisible } from './service';
import { scopeIdsOf } from './task-scope';
import type { Actor, Trx } from './service';

export interface ClosedCountLine {
  itemId: string;
  name: string;
  // المعدود المجمَّد بالوحدة الأساسية. The frozen counted quantity, in the base unit.
  counted: string;
  countedAt: Date;
  countedBy: string;
}
export interface ClosedCount {
  taskNo: number;
  title: string;
  warehouseId: string;
  // للمهمة نطاق، فما لم يُعدّ قد يكون خارجه. The task has a scope, so an uncounted item may simply be outside it.
  partial: boolean;
  lines: ClosedCountLine[];
}

// المهمة إن كانت مرئية ومغلقة. The task, if visible and closed.
export const closedTask = async (trx: Trx, actor: Actor, taskId: string) => {
  const task = await loadVisible(trx, actor, taskId, true);
  if (task.status !== 'closed')
    throw new AppError('TASK_NOT_CLOSED', 409, 'Only a closed task can be sent to the POS');
  return task;
};

// نتيجة مهمة مغلقة كما تحتاجها نقطة البيع: الكمية من النسخة المجمَّدة، ووقت آخر مسح ومن عدّ من السجلات.
// صنف لم يُمسح أصلاً لا يدخل (ليس عدّاً بصفر)، وصنف كل ما مُسح منه تالف يدخل بصفر.
// A closed task's result as the POS needs it: quantities from the frozen copy, last scan time and counters from the
// records. An item never scanned is left out (that is not a count of zero); one scanned only as damaged goes in as zero.
export const closedCount = async (trx: Trx, actor: Actor, taskId: string): Promise<ClosedCount> => {
  const task = await closedTask(trx, actor, taskId);
  const report = await frozenReport(trx, taskId);
  const scans = await countedScans(trx, taskId);
  const scope = (await scopeIdsOf(trx, [taskId])).get(taskId);
  const lines: ClosedCountLine[] = [];
  for (const r of report.rows) {
    const scan = scans.get(r.itemId);
    if (!scan) continue;
    lines.push({
      itemId: r.itemId,
      name: report.info.get(r.itemId)?.name ?? r.itemId,
      counted: r.counted,
      countedAt: scan.at,
      countedBy: scan.by,
    });
  }
  return {
    taskNo: Number(task.task_no),
    title: task.title,
    warehouseId: task.warehouse_id,
    partial:
      task.scope_categories !== null ||
      task.scope_suppliers !== null ||
      (scope?.itemIds.length ?? 0) > 0 ||
      (scope?.locationIds.length ?? 0) > 0,
    lines,
  };
};
