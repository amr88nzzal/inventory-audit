import {
  buildVarianceReport,
  searchTerms,
  offsetOf,
  pageMeta,
  reconciliationToCsv,
  resultsToCsv,
} from '@inventory/shared';
import type { PageMeta, ReportRow, ReportSummary, TaskResultsQuery } from '@inventory/shared';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';
import { withTenant } from '../../db';
import { loadVisible } from './service';
import { markExported } from './export-state';
import type { Actor, TaskDeps, Trx } from './service';

export interface ResultRowView extends ReportRow {
  round: number;
  recountPending: boolean;
  barcode: string;
  name: string;
  baseUnit: string;
  // الكمية التالفة بالوحدة الأساسية، خارج المعدود والفرق. Damaged quantity in the base unit, outside counted and the variance.
  damaged: string;
}
export interface UnknownView {
  barcode: string;
  quantity: string;
  records: number;
}
export interface ResultsMeta extends PageMeta {
  frozen: boolean;
  // لقطة الرصيد مربوطة بالمهمة أصلاً؟ وإن رُبطت فهل كلها أصفار؟ غياب الربط عطل لا «مطابق».
  // Is a balance snapshot linked at all, and if so is it all zeros? An unlinked snapshot is a fault, never a "match".
  balancesLinked: boolean;
  balancesAllZero: boolean;
  summary: ReportSummary & {
    unknownBarcodes: number;
    unknownQuantity: string;
    // مجموع التالف كله (يشمل أصنافاً بلا صف ومجهولة). All damaged quantity, including items with no row and unknown ones.
    damagedQuantity: string;
    recountPending: number;
  };
}

// الصنف الفعلي للسجل: المحفوظ وقت المسح، وإلا الصنف الحي الذي يحمل الباركود الآن. بهذا يلتحق عدّ مجهول
// بصنف أُنشئ لاحقاً (باعتماد مادة جديدة) دون تعديل السجل (إضافة فقط). يُجمَّد عند الإغلاق كسائر النتائج.
// The record's effective item: the one saved at scan time, else the live item carrying the barcode now. A count of an
// unknown barcode thus joins an item created later (by approving a new item) without editing the record (append-only).
// Frozen at close like every other result.
const resolvedItem = (alias: string) =>
  sql<string | null>`coalesce(${sql.raw(alias)}.item_id, (
    select i.id from items i
    where i.deleted_at is null and i.active and (
      i.barcode = ${sql.raw(alias)}.barcode
      or i.id in (
        select b.item_id from item_barcodes b
        where b.barcode = ${sql.raw(alias)}.barcode and b.deleted_at is null
      )
      or i.id in (
        select u.item_id from item_units u
        where u.barcode = ${sql.raw(alias)}.barcode
      )
    )
  ))`;

// الكمية الأساسية الفعلية: سجل مجهول بباركود صار لاحقاً باركود وحدة تعبئة كان
// أساسيُّه كميتَه الخام (المعامل لم يكن معروفاً وقت المسح)، فيُضرب بالمعامل المجمَّد
// لحظة الربط (barcode_factor) لا بمعامل الوحدة الحالي، فلا يغيّره تعديل معامل لاحق؛
// غيره أساسيُّه المجمَّد وقت المسح كما هو.
// The effective base quantity: an unknown record whose barcode later became a pack-unit
// barcode stored its raw quantity as base (the factor was unknown at scan time), so it
// is multiplied by the factor frozen at link time (barcode_factor), not the unit's current
// factor, so a later factor edit cannot move it; anything else keeps its frozen scan-time base.
export interface ResolvedPackUnit {
  itemId: string;
  itemName: string;
  sku: string | null;
  baseUnit: string;
  unitName: string;
  factor: string;
}

// باركودات مجهولة صارت لاحقاً باركودات وحدة تعبئة: الصنف والوحدة الحاليان والمعامل
// المجمَّد لحظة الربط، لتعرض قائمة القراءات وتقريرها ما تحسبه النتائج فعلاً لا الكمية الخام.
// Unknown barcodes that later became pack-unit barcodes: the current item and unit and the
// factor frozen at link time, so the scans list and readings report show what the results
// actually count, not the raw quantity.
export const resolvedPackUnits = async (
  trx: Trx,
  barcodes: readonly string[],
): Promise<Map<string, ResolvedPackUnit>> => {
  const out = new Map<string, ResolvedPackUnit>();
  const codes = [...new Set(barcodes)];
  for (let i = 0; i < codes.length; i += 1000) {
    const rows = await trx
      .selectFrom('item_units as u')
      .innerJoin('items as i', 'i.id', 'u.item_id')
      .select([
        'u.barcode as barcode',
        'u.name as unit_name',
        // المعامل المجمَّد لحظة الربط، كالحساب تماماً. The link-time frozen factor, exactly as counted.
        sql<string>`coalesce(u.barcode_factor, u.factor)`.as('factor'),
        'i.id as item_id',
        'i.name as item_name',
        'i.sku as sku',
        'i.base_unit as base_unit',
      ])
      .where('u.barcode', 'in', codes.slice(i, i + 1000))
      .where('i.deleted_at', 'is', null)
      .where('i.active', '=', true)
      .execute();
    for (const r of rows)
      if (r.barcode)
        out.set(r.barcode, {
          itemId: r.item_id,
          itemName: r.item_name,
          sku: r.sku,
          baseUnit: r.base_unit,
          unitName: r.unit_name,
          factor: r.factor,
        });
  }
  return out;
};

const resolvedBaseQuantity = (alias: string) =>
  sql<string>`case when ${sql.raw(alias)}.item_id is null and ${sql.raw(alias)}.unit_id is null
    then coalesce((
      select ${sql.raw(alias)}.quantity * coalesce(u.barcode_factor, u.factor) from item_units u
      join items i on i.id = u.item_id and i.deleted_at is null and i.active
      where u.barcode = ${sql.raw(alias)}.barcode
    ), ${sql.raw(alias)}.base_quantity)
    else ${sql.raw(alias)}.base_quantity end`;

// العدّات السارية: سجلات count التي لم يلغها سجل void، مجمّعة حسب الصنف والموقع في قاعدة البيانات.
// Effective counts: count records not voided, grouped by item and location inside the database.
const effectiveCounts = (trx: Trx, taskId: string) =>
  trx
    .selectFrom('audit_records as r')
    .select([
      resolvedItem('r').as('item_id'),
      'r.location_id',
      sql<string>`sum(${resolvedBaseQuantity('r')})`.as('quantity'),
      sql<number>`max(r.round)`.as('round'),
    ])
    .where('r.task_id', '=', taskId)
    .where('r.kind', '=', 'count')
    .where(sql<boolean>`${resolvedItem('r')} is not null`)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb.selectFrom('audit_records as v').select('v.id').whereRef('v.voids_id', '=', 'r.id'),
        ),
      ),
    )
    // الجولة السارية للصنف = أعلى جولة فيها عدّ غير ملغى؛ ما قبلها يبقى محفوظاً ولا يُحسب.
    // The effective round of an item is the highest round holding a non-voided count; earlier rounds stay stored but are not counted.
    .where(
      sql<boolean>`r.round = (
        select max(r2.round) from audit_records r2
        where r2.task_id = r.task_id and ${resolvedItem('r2')} = ${resolvedItem('r')} and r2.kind = 'count'
          and not exists (select 1 from audit_records v2 where v2.voids_id = r2.id)
      )`,
    )
    .groupBy([resolvedItem('r'), 'r.location_id']);

// الكمية التالفة السارية (غير الملغاة) حسب الصنف؛ المفتاح null للباركود المجهول. تُقرأ حيّة دائماً لأن السجلات للإضافة فقط
// ولا يصل مسح بعد الإغلاق، فلا حاجة لتجميدها. Effective (non-voided) damaged quantity per item; the null key is an unknown barcode.
// Always read live: records are append-only and no scan arrives after close, so there is nothing to freeze.
const damagedByItem = async (trx: Trx, taskId: string): Promise<Map<string | null, string>> => {
  const rows = await trx
    .selectFrom('audit_records as r')
    .select([
      resolvedItem('r').as('item_id'),
      sql<string>`sum(${resolvedBaseQuantity('r')})`.as('quantity'),
    ])
    .where('r.task_id', '=', taskId)
    .where('r.kind', '=', 'damaged')
    .where((eb) =>
      eb.not(
        eb.exists(
          eb.selectFrom('audit_records as v').select('v.id').whereRef('v.voids_id', '=', 'r.id'),
        ),
      ),
    )
    .groupBy(resolvedItem('r'))
    .execute();
  return new Map(rows.map((r) => [r.item_id, new Decimal(r.quantity).toFixed()]));
};

// آخر مسح سارٍ لكل صنف ومن مسحه: من الجولة السارية وحدها، أو من سجلات التالف إن لم يكن له عدّ سليم.
// The last effective scan of each item and who scanned it: from the effective round only, or from the damaged
// records when the item has no good count.
export const countedScans = async (
  trx: Trx,
  taskId: string,
): Promise<Map<string, { at: Date; by: string }>> => {
  const { rows } = await sql<{ item_id: string; at: Date; by: string }>`
    with live as (
      select ${resolvedItem('r')} as item_id, r.kind, r.round, r.scanned_at, r.user_id
      from audit_records r
      where r.task_id = ${taskId} and r.kind in ('count', 'damaged')
        and not exists (select 1 from audit_records v where v.voids_id = r.id)
    ), ranked as (
      select *, rank() over (
        partition by item_id
        order by (kind = 'count') desc, case when kind = 'count' then round end desc
      ) as pos
      from live where item_id is not null
    )
    select l.item_id, max(l.scanned_at) as at, string_agg(distinct u.display_name, '، ') as by
    from ranked l join users u on u.id = l.user_id
    where l.pos = 1 group by l.item_id`.execute(trx);
  return new Map(rows.map((r) => [r.item_id, { at: new Date(r.at), by: r.by }]));
};

// أصناف طُلبت إعادة عدّها ولم يصل عدّ الجولة الجديدة بعد. Items with a recount requested whose new-round count has not arrived yet.
export const pendingRecounts = async (trx: Trx, taskId: string): Promise<Set<string>> => {
  const rows = await sql<{ item_id: string }>`
    select distinct rc.item_id from audit_recounts rc
    where rc.task_id = ${taskId}
      and rc.round = (select max(x.round) from audit_recounts x where x.task_id = rc.task_id and x.item_id = rc.item_id)
      and not exists (
        select 1 from audit_records r
        where r.task_id = rc.task_id and r.item_id = rc.item_id and r.kind = 'count' and r.round = rc.round
          and not exists (select 1 from audit_records v where v.voids_id = r.id)
      )`.execute(trx);
  return new Set(rows.rows.map((r) => r.item_id));
};

const unknownRows = async (trx: Trx, taskId: string): Promise<UnknownView[]> => {
  const rows = await trx
    .selectFrom('audit_records as r')
    .select([
      'r.barcode',
      sql<string>`sum(r.quantity)`.as('quantity'),
      sql<string>`count(*)`.as('records'),
    ])
    .where('r.task_id', '=', taskId)
    .where('r.kind', '=', 'count')
    .where(sql<boolean>`${resolvedItem('r')} is null`)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb.selectFrom('audit_records as v').select('v.id').whereRef('v.voids_id', '=', 'r.id'),
        ),
      ),
    )
    .groupBy('r.barcode')
    .orderBy('r.barcode')
    .execute();
  return rows.map((r) => ({
    barcode: r.barcode as string,
    quantity: new Decimal(r.quantity).toFixed(),
    records: Number(r.records),
  }));
};

export interface Report {
  rows: ReportRow[];
  summary: ReportSummary;
  unknown: UnknownView[];
  info: Map<string, ItemInfo>;
  rounds: Map<string, number>;
  pending: Set<string>;
  damaged: Map<string | null, string>;
  balancesLinked: boolean;
  balancesAllZero: boolean;
  // true = نتيجة مجمَّدة عند الإغلاق. true = the result frozen at close.
  frozen: boolean;
}
interface ItemInfo {
  barcode: string;
  name: string;
  base_unit: string;
  tolerance_pct: string | null;
  search_text: string;
}

const loadInfo = async (
  trx: Trx,
  ids: string[],
): Promise<Map<string, ItemInfo & { id: string }>> => {
  const info = new Map<string, ItemInfo & { id: string }>();
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await trx
      .selectFrom('items')
      .select(['id', 'barcode', 'name', 'base_unit', 'tolerance_pct', 'search_text'])
      .where('id', 'in', ids.slice(i, i + 1000))
      .execute();
    for (const r of rows) info.set(r.id, r);
  }
  return info;
};

// الحساب الحيّ من السجلات ولقطة الرصيد. Live calculation from the records and the balance snapshot.
export const liveReport = async (
  trx: Trx,
  task: { id: string; aggregate_locations: boolean; tolerance_pct: string | null },
  defaultTolerancePct: string,
): Promise<Report> => {
  const countedRows = await effectiveCounts(trx, task.id).execute();
  const rounds = new Map<string, number>();
  for (const r of countedRows) rounds.set(r.item_id as string, Number(r.round));
  const counted = countedRows.map((r) => ({
    itemId: r.item_id as string,
    locationId: r.location_id,
    quantity: r.quantity,
  }));
  const theoretical = (
    await trx
      .selectFrom('audit_task_balances')
      .select(['item_id', 'quantity'])
      .where('task_id', '=', task.id)
      .execute()
  ).map((r) => ({ itemId: r.item_id, quantity: r.quantity }));
  const ids = [...new Set([...counted.map((c) => c.itemId), ...theoretical.map((t) => t.itemId)])];
  const info = await loadInfo(trx, ids);
  const itemTolerances: Record<string, string | null> = {};
  for (const [id, r] of info) itemTolerances[id] = r.tolerance_pct;
  const report = buildVarianceReport({
    counted,
    theoretical,
    itemTolerances,
    taskTolerancePct: task.tolerance_pct,
    defaultTolerancePct,
    aggregateLocations: task.aggregate_locations,
  });
  return {
    ...report,
    unknown: await unknownRows(trx, task.id),
    info,
    rounds,
    pending: await pendingRecounts(trx, task.id),
    damaged: await damagedByItem(trx, task.id),
    balancesLinked: theoretical.length > 0,
    balancesAllZero:
      theoretical.length > 0 && theoretical.every((t) => new Decimal(t.quantity).isZero()),
    frozen: false,
  };
};

// النتيجة المجمَّدة بعد الإغلاق: لا تتأثر بأي تعديل لاحق. The frozen result after close: unaffected by any later edit.
export const frozenReport = async (trx: Trx, taskId: string): Promise<Report> => {
  const stored = await trx
    .selectFrom('audit_task_results')
    .selectAll()
    .where('task_id', '=', taskId)
    .execute();
  const rows: ReportRow[] = stored.map((r) => ({
    itemId: r.item_id,
    counted: new Decimal(r.counted).toFixed(),
    theoretical: new Decimal(r.theoretical).toFixed(),
    difference: new Decimal(r.difference).toFixed(),
    differencePct: r.difference_pct === null ? null : new Decimal(r.difference_pct).toFixed(),
    status: r.status,
    appliedTolerancePct: new Decimal(r.applied_tolerance_pct).toFixed(),
    flaggedForRecount: r.flagged_for_recount,
    ...(r.locations ? { locations: r.locations } : {}),
  }));
  const summary: ReportSummary = {
    items: rows.length,
    matched: rows.filter((r) => r.status === 'match').length,
    over: rows.filter((r) => r.status === 'over').length,
    short: rows.filter((r) => r.status === 'short').length,
    flagged: rows.filter((r) => r.flaggedForRecount).length,
    totalCounted: rows.reduce((a, r) => a.plus(r.counted), new Decimal(0)).toFixed(),
    totalTheoretical: rows.reduce((a, r) => a.plus(r.theoretical), new Decimal(0)).toFixed(),
    totalDifference: rows.reduce((a, r) => a.plus(r.difference), new Decimal(0)).toFixed(),
  };
  const unknown = (
    await trx
      .selectFrom('audit_task_unknown')
      .select(['barcode', 'quantity', 'records'])
      .where('task_id', '=', taskId)
      .orderBy('barcode')
      .execute()
  ).map((u) => ({
    barcode: u.barcode,
    quantity: new Decimal(u.quantity).toFixed(),
    records: u.records,
  }));
  const snapshot = await trx
    .selectFrom('audit_task_balances')
    .select(['quantity'])
    .where('task_id', '=', taskId)
    .execute();
  return {
    rows,
    summary,
    unknown,
    info: await loadInfo(
      trx,
      rows.map((r) => r.itemId),
    ),
    rounds: new Map(stored.map((r) => [r.item_id, r.round])),
    pending: new Set<string>(),
    damaged: await damagedByItem(trx, taskId),
    balancesLinked: snapshot.length > 0,
    balancesAllZero: snapshot.length > 0 && snapshot.every((b) => new Decimal(b.quantity).isZero()),
    frozen: true,
  };
};

// الصفوف بعد الفلترة والبحث والترتيب (دون ترقيم)، يشترك فيها العرض والتصدير فلا يختلفان.
// Rows after filter, search and sort (no paging), shared by the view and the export so they can never differ.
const buildRows = (report: Report, query: TaskResultsQuery): ResultRowView[] => {
  const { info } = report;
  let rows: ResultRowView[] = report.rows.map((r) => {
    const i = info.get(r.itemId);
    return {
      ...r,
      round: report.rounds.get(r.itemId) ?? 1,
      recountPending: report.pending.has(r.itemId),
      damaged: report.damaged.get(r.itemId) ?? '0',
      barcode: i?.barcode ?? '',
      name: i?.name ?? '',
      baseUnit: i?.base_unit ?? '',
    };
  });
  if (query.filter === 'flagged') rows = rows.filter((r) => r.flaggedForRecount);
  else if (query.filter !== 'all') rows = rows.filter((r) => r.status === query.filter);
  if (query.q) {
    const words = searchTerms(query.q);
    rows = rows.filter((r) => {
      const text = info.get(r.itemId)?.search_text ?? '';
      const barcode = r.barcode.toLowerCase();
      return words.every((w) => text.includes(w) || barcode.includes(w));
    });
  }
  if (query.sort === 'difference')
    rows.sort(
      (a, b) =>
        new Decimal(b.difference).abs().comparedTo(new Decimal(a.difference).abs()) ||
        a.name.localeCompare(b.name) ||
        a.itemId.localeCompare(b.itemId),
    );
  else if (query.sort === 'name')
    rows.sort((a, b) => a.name.localeCompare(b.name) || a.itemId.localeCompare(b.itemId));
  else rows.sort((a, b) => a.barcode.localeCompare(b.barcode) || a.itemId.localeCompare(b.itemId));
  return rows;
};

// نتائج الجرد: الفرق لكل صنف مقابل لقطة الرصيد. للمشرفين (read_all) فقط، فلا تكشف الرصيد في العد الأعمى.
// بعد الإغلاق تُقرأ النتيجة المجمَّدة. Count results: per-item variance against the balance snapshot. Supervisors (read_all) only,
// so a blind count never leaks the balance. After close the frozen result is read.
export const taskResults = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  query: TaskResultsQuery,
): Promise<{ data: ResultRowView[]; meta: ResultsMeta }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    const report =
      task.status === 'closed'
        ? await frozenReport(trx, taskId)
        : await liveReport(trx, task, query.tolerancePct);
    const { unknown } = report;
    const rows = buildRows(report, query);

    const start = offsetOf(query.page, query.pageSize);
    const unknownQty = unknown.reduce((s, u) => s.plus(u.quantity), new Decimal(0));
    return {
      data: rows.slice(start, start + query.pageSize),
      meta: {
        ...pageMeta(query.page, query.pageSize, rows.length),
        frozen: report.frozen,
        balancesLinked: report.balancesLinked,
        balancesAllZero: report.balancesAllZero,
        summary: {
          ...report.summary,
          recountPending: report.pending.size,
          unknownBarcodes: unknown.length,
          unknownQuantity: unknownQty.toFixed(),
          damagedQuantity: [...report.damaged.values()]
            .reduce((a, q) => a.plus(q), new Decimal(0))
            .toFixed(),
        },
      },
    };
  });

// تصدير حيّ بلا لقطة مربوطة أو بلقطة كلها أصفار مع عدّ فعلي: يُمنع، فالفرق عندها وهمي وحالة
// «مطابق» كاذبة (عطل الربط في التقرير الذهبي). بعد الإغلاق بالإقرار الواعي يُسمح.
// A live export with no linked snapshot, or an all-zero one, alongside real counts is refused: the
// variance would be fictitious and "match" false (the golden report's linking fault). After an
// acknowledged close it is allowed.
export const assertExportableBalances = (report: Report): void => {
  if (report.frozen) return;
  const counted = new Decimal(report.summary.totalCounted);
  if (!report.balancesLinked && counted.gt(0))
    throw new AppError(
      'BALANCES_NOT_LINKED',
      409,
      'No balance snapshot is linked to this task; link balances before exporting variances',
    );
  if (report.balancesAllZero && counted.gt(0))
    throw new AppError(
      'BALANCES_ALL_ZERO',
      409,
      'Every linked balance is zero while items were counted; verify the snapshot before exporting',
    );
};

// تصدير النتائج كاملةً (بكل الصفحات) بنفس الفلتر والترتيب؛ يُقرأ المجمَّد بعد الإغلاق.
// Export the whole result (all pages) with the same filter and sort; the frozen copy is read after close.
export const exportResults = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  query: TaskResultsQuery,
): Promise<{ csv: string; taskNo: number }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    const report =
      task.status === 'closed'
        ? await frozenReport(trx, taskId)
        : await liveReport(trx, task, query.tolerancePct);
    assertExportableBalances(report);
    const rows = buildRows(report, query);
    await markExported(trx, taskId, 'csv');
    await recordAudit(trx, actor, {
      action: 'task.export',
      entityType: 'task',
      entityId: taskId,
      details: { taskNo: task.task_no, rows: rows.length },
    });
    return { csv: resultsToCsv(rows), taskNo: task.task_no };
  });

// تصدير التسوية: للمهمة المغلقة فقط (النتيجة المجمَّدة)، الأصناف ذات الفرق وبسعر الصنف الحالي.
// Reconciliation export: closed tasks only (the frozen result), items with a variance, at the item's current price.
export const exportReconciliation = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
): Promise<{ csv: string; taskNo: number }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    if (task.status !== 'closed')
      throw new AppError('TASK_NOT_CLOSED', 409, 'Reconciliation needs a closed task', {
        status: task.status,
      });
    const report = await frozenReport(trx, taskId);
    const changed = report.rows.filter((r) => !new Decimal(r.difference).isZero());
    const prices = new Map<string, string | null>();
    const ids = changed.map((r) => r.itemId);
    for (let i = 0; i < ids.length; i += 1000) {
      const found = await trx
        .selectFrom('items')
        .select(['id', 'price'])
        .where('id', 'in', ids.slice(i, i + 1000))
        .execute();
      for (const f of found) prices.set(f.id, f.price);
    }
    const rows = changed.map((r) => {
      const i = report.info.get(r.itemId);
      return {
        barcode: i?.barcode ?? '',
        name: i?.name ?? '',
        baseUnit: i?.base_unit ?? '',
        theoretical: r.theoretical,
        counted: r.counted,
        difference: r.difference,
        unitPrice: prices.get(r.itemId) ?? null,
      };
    });
    await markExported(trx, taskId, 'reconciliation');
    await recordAudit(trx, actor, {
      action: 'task.reconciliation_export',
      entityType: 'task',
      entityId: taskId,
      details: { taskNo: task.task_no, rows: rows.length },
    });
    return {
      csv: reconciliationToCsv(task.task_no, task.warehouse_name, rows),
      taskNo: task.task_no,
    };
  });

export const unknownBarcodes = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  query: { page: number; pageSize: number },
): Promise<{ data: UnknownView[]; meta: PageMeta }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    const all =
      task.status === 'closed'
        ? (await frozenReport(trx, taskId)).unknown
        : await unknownRows(trx, taskId);
    const start = offsetOf(query.page, query.pageSize);
    return {
      data: all.slice(start, start + query.pageSize),
      meta: pageMeta(query.page, query.pageSize, all.length),
    };
  });
