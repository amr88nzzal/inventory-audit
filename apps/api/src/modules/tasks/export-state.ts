import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Trx } from './service';

// شارة تصدير المهمة: بصمة محتوى ما يغيّر التقرير (حالة المهمة ولقطتها وقراءاتها واعتماداتها).
// أي تغيير مؤثر بعد آخر تصدير يغيّر البصمة فيظهر «تغيّر منذ التصدير» بدل إرسال ملف قديم.
// Task export badge: a fingerprint of everything that changes the report (task state, snapshot,
// readings, approvals). Any material change after the last export changes it, so the badge shows
// "changed since export" instead of an old file being sent to accounting.
export interface ExportState {
  status: 'never' | 'exported' | 'changed';
  lastExportedAt: string | null;
  lastExportKind: string | null;
}

export const exportFingerprints = async (
  trx: Trx,
  taskIds: string[],
): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  if (taskIds.length === 0) return out;
  const tasks = await trx
    .selectFrom('audit_tasks')
    .select([
      'id',
      'title',
      'status',
      'warehouse_id',
      'blind_count',
      'aggregate_locations',
      'tolerance_pct',
      'closing_note',
      'balances_count',
      'balances_uploaded_at',
      'closed_at',
      'cancelled_at',
      'scope_categories',
      'scope_suppliers',
    ])
    .where('id', 'in', taskIds)
    .execute();
  const records = await trx
    .selectFrom('audit_records')
    .select([
      'task_id',
      sql<string>`count(*)`.as('n'),
      sql<string>`coalesce(max(received_at)::text, '')`.as('last'),
      sql<string>`coalesce(sum(base_quantity), 0)::text`.as('qty'),
      sql<string>`coalesce(sum(case when kind = 'damaged' then base_quantity else 0 end), 0)::text`.as(
        'damaged',
      ),
    ])
    .where('task_id', 'in', taskIds)
    .groupBy('task_id')
    .execute();
  const balances = await trx
    .selectFrom('audit_task_balances')
    .select([
      'task_id',
      sql<string>`count(*)`.as('n'),
      sql<string>`coalesce(sum(quantity), 0)::text`.as('qty'),
    ])
    .where('task_id', 'in', taskIds)
    .groupBy('task_id')
    .execute();
  const approvals = await trx
    .selectFrom('audit_task_variance_approvals')
    .select([
      'task_id',
      sql<string>`count(*)`.as('n'),
      sql<string>`coalesce(max(approved_at)::text, '')`.as('last'),
    ])
    .where('task_id', 'in', taskIds)
    .groupBy('task_id')
    .execute();
  const byId = <T extends { task_id: string }>(rows: T[]) =>
    new Map(rows.map((r) => [r.task_id, r]));
  const rec = byId(records);
  const bal = byId(balances);
  const app = byId(approvals);
  for (const t of tasks) {
    const payload = JSON.stringify({
      t: {
        ...t,
        balances_uploaded_at: t.balances_uploaded_at?.toISOString() ?? null,
        closed_at: t.closed_at?.toISOString() ?? null,
        cancelled_at: t.cancelled_at?.toISOString() ?? null,
      },
      r: rec.get(t.id) ?? null,
      b: bal.get(t.id) ?? null,
      a: app.get(t.id) ?? null,
    });
    out.set(t.id, createHash('sha256').update(payload).digest('hex'));
  }
  return out;
};

export const exportStateOf = (
  row: {
    last_exported_at: Date | null;
    last_export_kind: string | null;
    last_export_fingerprint: string | null;
  },
  currentFingerprint: string | undefined,
): ExportState => ({
  status: !row.last_exported_at
    ? 'never'
    : currentFingerprint && row.last_export_fingerprint !== currentFingerprint
      ? 'changed'
      : 'exported',
  lastExportedAt: row.last_exported_at ? new Date(row.last_exported_at).toISOString() : null,
  lastExportKind: row.last_export_kind,
});

// يُستدعى داخل معاملة التصدير نفسها: البصمة من المحتوى المصدَّر فعلاً ووقته الآن.
// Called inside the export transaction itself: the fingerprint is of the content actually exported, stamped now.
export const markExported = async (trx: Trx, taskId: string, kind: string): Promise<void> => {
  const fingerprint = (await exportFingerprints(trx, [taskId])).get(taskId) ?? null;
  await trx
    .updateTable('audit_tasks')
    .set({
      last_exported_at: new Date(),
      last_export_kind: kind,
      last_export_fingerprint: fingerprint,
    })
    .where('id', '=', taskId)
    .execute();
};
