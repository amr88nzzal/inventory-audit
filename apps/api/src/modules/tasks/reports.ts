import { hasScope, inScope } from '@inventory/shared';
import Decimal from 'decimal.js';
import { recordAudit } from '../audit';
import { withTenant } from '../../db';
import { writeXlsx } from '../../xlsx';
import { writePdfReport } from '../../pdf';
import type { XlsxSheet } from '../../xlsx';
import { assertExportableBalances, frozenReport, liveReport, resolvedPackUnits } from './results';
import type { Report } from './results';
import { loadVisible } from './service';
import { loadTaskScope } from './task-scope';
import { markExported } from './export-state';
import type { Actor, TaskDeps, Trx } from './service';

// تقارير Excel الثلاثة بصيغة الملف الذهبي: ملخص الفروقات (16 عموداً)، سجل القراءات (11)،
// أصناف لم تُجرد (9) — كلٌّ ملفاً وحده أو مجمّعة أوراقاً في ملف واحد، عربية RTL.
// حالة المطابقة تُحسب من اللقطة المربوطة؛ صنف بلا صف لقطة يظهر «بلا رصيد مربوط» لا «مطابق»
// (منطق القديم الذي أظهر 210 مطابقات برصيد صفر لا يُنسخ).
// The three Excel reports in the golden file's shape: variance summary (16 columns), readings log
// (11), uncounted items (9) — each alone or combined as sheets, Arabic RTL. Match status comes from
// the linked snapshot; an item with no snapshot row shows "no linked balance", never "match"
// (the old logic that showed 210 matches on zero balances is not copied).
export type ReportKind = 'summary' | 'readings' | 'uncounted' | 'combined';

const num = (v: string): number => Number(v);
const STATUS_AR = { match: 'مطابق', over: 'زيادة', short: 'نقص' } as const;
const TASK_STATUS_AR: Record<string, string> = {
  draft: 'مسودة',
  in_progress: 'قيد الجرد',
  closed: 'مغلقة — معتمدة',
  cancelled: 'ملغاة',
};

interface ItemExtra {
  sku: string | null;
  supplier: string | null;
  category: string | null;
  price: string | null;
}

const loadExtra = async (trx: Trx, ids: string[]): Promise<Map<string, ItemExtra>> => {
  const out = new Map<string, ItemExtra>();
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await trx
      .selectFrom('items')
      .select(['id', 'sku', 'supplier', 'category', 'price'])
      .where('id', 'in', ids.slice(i, i + 1000))
      .execute();
    for (const r of rows) out.set(r.id, r);
  }
  return out;
};

interface ReadingAgg {
  locations: Set<string>;
  employees: Set<string>;
  readings: number;
}

// تجميع القراءات السارية (عدّ غير ملغى في جولته السارية) لكل صنف: مواقع وموظفون وعدد.
// Aggregating the effective readings (non-voided counts in their effective round) per item: locations, employees, count.
const readingAgg = async (
  trx: Trx,
  taskId: string,
  rounds: Map<string, number>,
): Promise<Map<string, ReadingAgg>> => {
  const rows = await trx
    .selectFrom('audit_records as r')
    .innerJoin('users as u', 'u.id', 'r.user_id')
    .leftJoin('locations as l', 'l.id', 'r.location_id')
    .select([
      'r.item_id',
      'r.round',
      'u.display_name as user_name',
      'l.name as location_name',
      'l.code as location_code',
    ])
    .where('r.task_id', '=', taskId)
    .where('r.kind', '=', 'count')
    .where('r.item_id', 'is not', null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb.selectFrom('audit_records as v').select('v.id').whereRef('v.voids_id', '=', 'r.id'),
        ),
      ),
    )
    .execute();
  const out = new Map<string, ReadingAgg>();
  for (const r of rows) {
    const itemId = r.item_id as string;
    if (Number(r.round) !== (rounds.get(itemId) ?? 1)) continue;
    const agg = out.get(itemId) ?? { locations: new Set(), employees: new Set(), readings: 0 };
    if (r.location_name ?? r.location_code) agg.locations.add(r.location_name ?? r.location_code!);
    agg.employees.add(r.user_name);
    agg.readings += 1;
    out.set(itemId, agg);
  }
  return out;
};

const approvalNotes = async (trx: Trx, taskId: string): Promise<Map<string, string>> => {
  const rows = await trx
    .selectFrom('audit_task_variance_approvals as a')
    .innerJoin('variance_reasons as vr', 'vr.id', 'a.reason_id')
    .select(['a.item_id', 'vr.name as reason', 'a.note'])
    .where('a.task_id', '=', taskId)
    .execute();
  return new Map(rows.map((r) => [r.item_id, r.note ? `${r.reason} — ${r.note}` : r.reason]));
};

const summarySheet = async (
  trx: Trx,
  task: { id: string; task_no: number; status: string; warehouse_name: string },
  report: Report,
  snapshotIds: Set<string>,
  uncountedIds: Set<string>,
): Promise<XlsxSheet> => {
  const counted = report.rows.filter((r) => new Decimal(r.counted).gt(0));
  const extra = await loadExtra(
    trx,
    counted.map((r) => r.itemId),
  );
  const agg = await readingAgg(trx, task.id, report.rounds);
  const notes = await approvalNotes(trx, task.id);
  const uncounted = report.rows.filter(
    (r) => uncountedIds.has(r.itemId) && new Decimal(r.counted).isZero(),
  ).length;
  const rows: (string | number | null)[][] = [
    [`تقرير جرد مهمة رقم: ${task.task_no} (${TASK_STATUS_AR[task.status] ?? task.status})`],
    [
      `المستودع: ${task.warehouse_name}   |   الأصناف المجرودة: ${counted.length}   |   لم تُجرد: ${uncounted}   |   إجمالي النظري: ${report.summary.totalTheoretical}   |   إجمالي المجرود: ${report.summary.totalCounted}   |   صافي الفرق: ${report.summary.totalDifference}`,
    ],
    [],
    [
      'رمز المادة',
      'الباركود',
      'اسم الصنف',
      'المورد',
      'المجموعة / الفئة',
      'المواقع / الرفوف',
      'الموظفون',
      'الرصيد النظري',
      'الكمية المجرودة',
      'الفرق',
      'نسبة الفرق %',
      'قيمة الفرق',
      'حالة المطابقة',
      'كمية التالف',
      'عدد القراءات',
      'الملاحظات',
    ],
  ];
  const sorted = [...counted].sort((a, b) =>
    (report.info.get(a.itemId)?.barcode ?? '').localeCompare(
      report.info.get(b.itemId)?.barcode ?? '',
    ),
  );
  for (const r of sorted) {
    const info = report.info.get(r.itemId);
    const ex = extra.get(r.itemId);
    const a = agg.get(r.itemId);
    const linked = snapshotIds.has(r.itemId);
    const price = ex?.price ? new Decimal(ex.price) : null;
    rows.push([
      ex?.sku ?? '',
      info?.barcode ?? '',
      info?.name ?? '',
      ex?.supplier ?? '',
      ex?.category ?? '',
      a ? [...a.locations].join('، ') : '',
      a ? [...a.employees].join('، ') : '',
      linked ? num(r.theoretical) : null,
      num(r.counted),
      linked ? num(r.difference) : null,
      linked && r.differencePct !== null ? num(r.differencePct) : null,
      linked && price ? num(price.times(r.difference).toFixed(2)) : null,
      linked ? STATUS_AR[r.status] : 'بلا رصيد مربوط',
      num(report.damaged.get(r.itemId) ?? '0'),
      a?.readings ?? 0,
      notes.get(r.itemId) ?? (linked ? '' : 'لا صف لهذا الصنف في لقطة الرصيد'),
    ]);
  }
  return {
    name: 'ملخص الجرد والفروقات',
    rows,
    rtl: true,
    widths: [12, 16, 34, 18, 18, 16, 16, 13, 13, 10, 12, 12, 14, 11, 11, 26],
    freezeRows: 4,
    boldRows: [0, 3],
  };
};

const readingsSheet = async (trx: Trx, taskId: string): Promise<XlsxSheet> => {
  const rows = await trx
    .selectFrom('audit_records as r')
    .innerJoin('users as u', 'u.id', 'r.user_id')
    .leftJoin('items as i', 'i.id', 'r.item_id')
    .leftJoin('item_units as un', 'un.id', 'r.unit_id')
    .leftJoin('locations as l', 'l.id', 'r.location_id')
    .select((eb) => [
      'r.kind',
      'r.barcode',
      'r.item_id',
      'r.unit_id',
      'i.sku as sku',
      'i.name as item_name',
      'i.base_unit as base_unit',
      'u.display_name as user_name',
      'l.name as location_name',
      'l.code as location_code',
      'un.name as unit_name',
      'r.quantity',
      'r.base_quantity',
      'r.note',
      'r.scanned_at',
      eb
        .exists(
          eb.selectFrom('audit_records as v').select('v.id').whereRef('v.voids_id', '=', 'r.id'),
        )
        .as('voided'),
    ])
    .where('r.task_id', '=', taskId)
    .where('r.kind', 'in', ['count', 'damaged'])
    .orderBy('r.scanned_at', 'asc')
    .orderBy('r.id', 'asc')
    .execute();
  const out: (string | number | null)[][] = [
    [
      'الباركود',
      'رمز المادة',
      'اسم الصنف',
      'الموظف',
      'الموقع / الرف',
      'الوحدة',
      'الكمية بالوحدة',
      'الكمية الأساسية',
      'الحالة',
      'الملاحظات',
      'تاريخ ووقت القراءة',
    ],
  ];
  const packByBarcode = await resolvedPackUnits(
    trx,
    rows.filter((r) => !r.item_id && !r.unit_id && r.barcode).map((r) => r.barcode as string),
  );
  for (const r of rows) {
    // مجهول صار باركود تعبئة: الوحدة والأساسي بالمعامل كما تحسب النتائج، لا الخام.
    // An unknown that became a pack barcode: unit and base by the factor, as results count it.
    const pack = !r.item_id && !r.unit_id && r.barcode ? packByBarcode.get(r.barcode) : undefined;
    out.push([
      r.barcode ?? '',
      r.sku ?? pack?.sku ?? '',
      r.item_name ?? pack?.itemName ?? '',
      r.user_name,
      r.location_name ?? r.location_code ?? '',
      r.unit_name ?? pack?.unitName ?? r.base_unit ?? pack?.baseUnit ?? '',
      r.quantity === null ? null : num(r.quantity),
      r.base_quantity === null
        ? null
        : num(
            pack && r.quantity !== null
              ? new Decimal(r.quantity).times(pack.factor).toFixed()
              : r.base_quantity,
          ),
      r.voided ? 'ملغاة' : r.kind === 'damaged' ? 'تالف' : 'سليم',
      r.note ?? '',
      new Date(r.scanned_at).toISOString().slice(0, 19).replace('T', ' '),
    ]);
  }
  return {
    name: 'سجل القراءات التفصيلي',
    rows: out,
    rtl: true,
    widths: [16, 12, 34, 16, 16, 12, 14, 14, 10, 26, 20],
    freezeRows: 1,
    boldRows: [0],
  };
};

const uncountedSheet = async (
  trx: Trx,
  task: { warehouse_name: string },
  report: Report,
  snapshotIds: Set<string>,
): Promise<XlsxSheet> => {
  const rows = report.rows.filter(
    (r) => snapshotIds.has(r.itemId) && new Decimal(r.counted).isZero(),
  );
  const extra = await loadExtra(
    trx,
    rows.map((r) => r.itemId),
  );
  const out: (string | number | null)[][] = [
    [
      'رمز المادة',
      'الباركود',
      'اسم الصنف',
      'المستودع',
      'المورد',
      'المجموعة / الفئة',
      'الرصيد النظري',
      'السعر',
      'القيمة المفقودة',
    ],
  ];
  const sorted = [...rows].sort((a, b) =>
    (report.info.get(a.itemId)?.barcode ?? '').localeCompare(
      report.info.get(b.itemId)?.barcode ?? '',
    ),
  );
  for (const r of sorted) {
    const info = report.info.get(r.itemId);
    const ex = extra.get(r.itemId);
    const price = ex?.price ? new Decimal(ex.price) : null;
    out.push([
      ex?.sku ?? '',
      info?.barcode ?? '',
      info?.name ?? '',
      task.warehouse_name,
      ex?.supplier ?? '',
      ex?.category ?? '',
      num(r.theoretical),
      price ? num(price.toFixed()) : null,
      price ? num(price.times(r.theoretical).toFixed(2)) : null,
    ]);
  }
  return {
    name: 'أصناف لم تُجرد',
    rows: out,
    rtl: true,
    widths: [12, 16, 34, 14, 18, 18, 13, 10, 14],
    freezeRows: 1,
    boldRows: [0],
  };
};

// تصدير تقرير Excel واحد أو المجمّع؛ للمشرف فقط (يكشف النظري). سجل القراءات وحده لا يكشف رصيداً
// فيُسمح به حتى قبل ربط اللقطة، أما الملخص وغير المجرودة والمجمّع فتخضع لحرّاس الربط.
// Exporting one Excel report or the combined file; supervisor-only (it reveals theoretical balances).
// The readings log alone reveals no balance, so it is allowed before linking; summary, uncounted and
// combined obey the linking guards.
export const exportTaskReport = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  kind: ReportKind,
): Promise<{ xlsx: Buffer; filename: string; taskNo: number }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    const report =
      task.status === 'closed' ? await frozenReport(trx, taskId) : await liveReport(trx, task, '0');
    if (kind !== 'readings') assertExportableBalances(report);
    const snapshot = await trx
      .selectFrom('audit_task_balances')
      .select(['item_id'])
      .where('task_id', '=', taskId)
      .execute();
    const snapshotIds = new Set(snapshot.map((s) => s.item_id));
    // غير المجرودة من اللقطة لكن مقصورة على أصناف داخل نطاق الأصناف إن وُجد حصر.
    // Uncounted items come from the snapshot but are limited to items inside the item
    // scope when a restriction exists.
    const scope = await loadTaskScope(trx, task);
    let uncountedIds = snapshotIds;
    if (hasScope(scope) && snapshotIds.size > 0) {
      const scoped = new Set<string>();
      const ids = [...snapshotIds];
      for (let i = 0; i < ids.length; i += 1000) {
        const rows = await trx
          .selectFrom('items')
          .select(['id', 'category', 'supplier'])
          .where('id', 'in', ids.slice(i, i + 1000))
          .execute();
        for (const r of rows) if (inScope(scope, r)) scoped.add(r.id);
      }
      uncountedIds = scoped;
    }
    const sheets: XlsxSheet[] = [];
    if (kind === 'summary' || kind === 'combined')
      sheets.push(await summarySheet(trx, task, report, snapshotIds, uncountedIds));
    if (kind === 'readings' || kind === 'combined') sheets.push(await readingsSheet(trx, taskId));
    if (kind === 'uncounted' || kind === 'combined')
      sheets.push(await uncountedSheet(trx, task, report, uncountedIds));
    await markExported(trx, taskId, kind);
    await recordAudit(trx, actor, {
      action: 'task.report_export',
      entityType: 'task',
      entityId: taskId,
      details: { taskNo: task.task_no, kind },
    });
    return {
      xlsx: writeXlsx(sheets),
      filename: `task-${task.task_no}-${kind}-report.xlsx`,
      taskNo: task.task_no,
    };
  });

// محضر PDF رسمي عربي RTL بنفس أرقام ملخص Excel (ومن النتيجة المجمّدة بعد الإغلاق)،
// بتاريخ طباعة وخانتي توقيع أمين المستودع والمحاسب. للمشرف فقط كسائر التقارير.
// Official Arabic RTL PDF minutes with the same numbers as the Excel summary (frozen
// result after close), print date, and warehouse-keeper + accountant signature boxes.
export const exportTaskPdf = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
): Promise<{ pdf: Buffer; filename: string; taskNo: number }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    const report =
      task.status === 'closed' ? await frozenReport(trx, taskId) : await liveReport(trx, task, '0');
    assertExportableBalances(report);
    const extra = await loadExtra(
      trx,
      report.rows.map((r) => r.itemId),
    );
    const rows = report.rows.map((r) => {
      const info = report.info.get(r.itemId);
      return [
        extra.get(r.itemId)?.sku ?? null,
        info?.barcode ?? null,
        info?.name ?? null,
        info?.base_unit ?? null,
        r.theoretical,
        r.counted,
        r.difference,
        r.differencePct === null ? null : `${r.differencePct}%`,
        STATUS_AR[r.status],
        report.damaged.get(r.itemId) ?? '0',
      ];
    });
    const pdf = writePdfReport({
      title: `محضر جرد مهمة رقم ${task.task_no}`,
      subtitle: task.title,
      metadata: [
        { label: 'المستودع', value: task.warehouse_name },
        { label: 'حالة المهمة', value: TASK_STATUS_AR[task.status] ?? task.status },
        { label: 'الأصناف', value: report.summary.items },
        { label: 'المطابقة', value: report.summary.matched },
        { label: 'الزيادة', value: report.summary.over },
        { label: 'النقص', value: report.summary.short },
      ],
      columns: [
        { header: 'رمز المادة', width: 1.2, dir: 'ltr' },
        { header: 'الباركود', width: 1.6, dir: 'ltr' },
        { header: 'اسم الصنف', width: 3 },
        { header: 'الوحدة', width: 1 },
        { header: 'النظري', width: 1, dir: 'ltr', align: 'center' },
        { header: 'المجرود', width: 1, dir: 'ltr', align: 'center' },
        { header: 'الفرق', width: 1, dir: 'ltr', align: 'center' },
        { header: 'الفرق %', width: 1, dir: 'ltr', align: 'center' },
        { header: 'الحالة', width: 1, align: 'center' },
        { header: 'التالف', width: 1, dir: 'ltr', align: 'center' },
      ],
      rows,
      totals: [
        { label: 'إجمالي النظري', value: report.summary.totalTheoretical },
        { label: 'إجمالي المجرود', value: report.summary.totalCounted },
        { label: 'صافي الفرق', value: report.summary.totalDifference, emphasis: true },
      ],
      signatures: [{ role: 'أمين المستودع' }, { role: 'المحاسب' }],
      printedAt: new Date(),
      orientation: 'landscape',
    });
    await markExported(trx, taskId, 'pdf');
    await recordAudit(trx, actor, {
      action: 'task.report_export',
      entityType: 'task',
      entityId: taskId,
      details: { taskNo: task.task_no, kind: 'pdf' },
    });
    return { pdf, filename: `task-${task.task_no}-report.pdf`, taskNo: task.task_no };
  });
