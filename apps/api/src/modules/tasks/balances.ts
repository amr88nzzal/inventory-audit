import {
  IMPORT_ERRORS_CAP,
  inScope,
  escapeLike,
  searchTerms,
  offsetOf,
  pageMeta,
} from '@inventory/shared';
import type { ImportRowError, PageMeta, ParsedBalances } from '@inventory/shared';
import { sql } from 'kysely';
import { withTenant } from '../../db';
import { AppError } from '../../errors';
import { isEditable } from '@inventory/shared';
import { loadVisible } from './service';
import type { Actor, TaskDeps, Trx } from './service';

export interface BalancesReport {
  mode: 'preview' | 'apply';
  totalRows: number;
  // صفوف ستُكتب (أو كُتبت) في اللقطة. Rows that will be (or were) written to the snapshot.
  validRows: number;
  skipped: number;
  errorsTotal: number;
  errors: ImportRowError[];
  errorsTruncated: boolean;
  ignoredColumns: string[];
}

export interface BalanceView {
  itemId: string;
  barcode: string;
  name: string;
  baseUnit: string;
  quantity: string;
}

const CHUNK = 1000;
const chunks = <T>(xs: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
  return out;
};

// رفع لقطة الرصيد: تستبدل اللقطة السابقة كاملة، والمهمة مسودة فقط (بعد البدء تُجمَّد).
// الباركود المجهول خطأ في سطره، لا يُنشئ صنفاً بصمت.
// Uploading a snapshot replaces the previous one wholesale, draft tasks only (frozen after start).
// An unknown barcode is an error on its line; it never silently creates an item.
export const uploadBalances = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  parsed: ParsedBalances,
  opts: { mode: 'preview' | 'apply'; skipInvalid: boolean },
): Promise<BalancesReport> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    if (!isEditable(task.status))
      throw new AppError(
        'TASK_NOT_EDITABLE',
        409,
        'Balances can only be uploaded to a draft task',
        {
          status: task.status,
        },
      );

    const itemOf = new Map<
      string,
      { id: string; category: string | null; supplier: string | null }
    >();
    for (const part of chunks(parsed.rows.map((r) => r.barcode))) {
      const found = await trx
        .selectFrom('items')
        .select(['id', 'barcode', 'category', 'supplier'])
        .where('barcode', 'in', part)
        .where('deleted_at', 'is', null)
        .execute();
      for (const f of found) itemOf.set(f.barcode, f);
      // البديل وباركود التعبئة يحلّان لصنفهما؛ الكمية تبقى بالوحدة الأساسية كما في الملف.
      // An alias or pack barcode resolves to its item; the quantity stays in base units as in the file.
      const viaAlias = await trx
        .selectFrom('item_barcodes as b')
        .innerJoin('items as i', 'i.id', 'b.item_id')
        .select([
          'b.barcode as barcode',
          'i.id as id',
          'i.category as category',
          'i.supplier as supplier',
        ])
        .where('b.barcode', 'in', part)
        .where('b.deleted_at', 'is', null)
        .where('i.deleted_at', 'is', null)
        .execute();
      for (const f of viaAlias) if (!itemOf.has(f.barcode)) itemOf.set(f.barcode, f);
      const viaUnit = await trx
        .selectFrom('item_units as u')
        .innerJoin('items as i', 'i.id', 'u.item_id')
        .select([
          'u.barcode as barcode',
          'i.id as id',
          'i.category as category',
          'i.supplier as supplier',
        ])
        .where('u.barcode', 'in', part)
        .where('i.deleted_at', 'is', null)
        .execute();
      for (const f of viaUnit) if (f.barcode && !itemOf.has(f.barcode)) itemOf.set(f.barcode, f);
    }
    const dbErrors: ImportRowError[] = [];
    const good: { itemId: string; quantity: string }[] = [];
    const seenItems = new Set<string>();
    for (const r of parsed.rows) {
      const item = itemOf.get(r.barcode);
      // صنف واحد بباركودين في الملف (أساسي وتعبئة مثلاً) خطأ صريح لا كتابة مزدوجة.
      // One item under two barcodes in the file (primary and pack, say) is an explicit error, not a double write.
      if (item && seenItems.has(item.id)) {
        dbErrors.push({
          line: r.line,
          field: null,
          code: 'DUPLICATE_IN_FILE',
          message: 'This item already appears in the file under another barcode',
        });
        continue;
      }
      if (item) seenItems.add(item.id);
      if (!item)
        dbErrors.push({
          line: r.line,
          field: null,
          code: 'ITEM_NOT_FOUND',
          message: 'No item has this barcode',
        });
      else if (
        !inScope(
          { categories: task.scope_categories, suppliers: task.scope_suppliers },
          { category: item.category, supplier: item.supplier },
        )
      )
        dbErrors.push({
          line: r.line,
          field: null,
          code: 'ITEM_OUT_OF_SCOPE',
          message: 'The item is outside the task scope',
        });
      else good.push({ itemId: item.id, quantity: r.quantity });
    }
    const all = [...parsed.errors, ...dbErrors].sort((a, b) => a.line - b.line);
    const report: BalancesReport = {
      mode: opts.mode,
      totalRows: parsed.totalRows,
      validRows: good.length,
      skipped: opts.skipInvalid ? all.length : 0,
      errorsTotal: all.length,
      errors: all.slice(0, IMPORT_ERRORS_CAP),
      errorsTruncated: all.length > IMPORT_ERRORS_CAP,
      ignoredColumns: parsed.ignoredColumns,
    };
    if (opts.mode === 'preview') return report;
    if (all.length > 0 && !opts.skipInvalid)
      throw new AppError('IMPORT_INVALID', 422, 'The file has invalid rows; nothing was imported', {
        ...report,
        validRows: 0,
      });
    if (good.length === 0)
      throw new AppError('IMPORT_EMPTY', 422, 'No valid rows to import', report);

    await bindSnapshot(trx, actor, taskId, good);
    return report;
  });

const pad = (n: number): number => Math.max(1, n);

// العد الأعمى: من لا يملك read_all لا يرى الرصيد النظري إطلاقاً (403)، حتى لو كانت المهمة له.
// Blind count: without read_all you never see the theoretical balance (403), even for your own task.
export const listBalances = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  seeAll: boolean,
  query: { q?: string | undefined; page: number; pageSize: number },
): Promise<{ data: BalanceView[]; meta: PageMeta }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, seeAll);
    if (task.blind_count && !seeAll)
      throw new AppError('BLIND_COUNT', 403, 'This task hides the system balance');
    let q = trx
      .selectFrom('audit_task_balances as b')
      .innerJoin('items as i', 'i.id', 'b.item_id')
      .where('b.task_id', '=', taskId);
    if (query.q) {
      // لكل كلمة: في النص المطبَّع أو في الباركود حرفياً. Per word: in the normalized text, or literally in the barcode.
      for (const w of searchTerms(query.q)) {
        const like = `%${escapeLike(w)}%`;
        q = q.where((eb) =>
          eb.or([eb('i.search_text', 'like', like), eb('i.barcode', 'like', like)]),
        );
      }
    }
    const total = Number(
      (await q.select(sql<string>`count(*)`.as('n')).executeTakeFirstOrThrow()).n,
    );
    const rows = await q
      .select(['i.id as item_id', 'i.barcode', 'i.name', 'i.base_unit', 'b.quantity'])
      .orderBy('i.barcode')
      .limit(query.pageSize)
      .offset(offsetOf(pad(query.page), query.pageSize))
      .execute();
    return {
      data: rows.map((r) => ({
        itemId: r.item_id,
        barcode: r.barcode,
        name: r.name,
        baseUnit: r.base_unit,
        quantity: r.quantity,
      })),
      meta: pageMeta(query.page, query.pageSize, total),
    };
  });

// ربط لقطة الأرصدة بالمهمة: استبدال كامل وتحديث عدّادها ووقتها، داخل معاملة المستدعي.
// Binding the balance snapshot to the task: wholesale replacement plus its counter/timestamp, inside the caller's transaction.
export const bindSnapshot = async (
  trx: Trx,
  actor: Actor,
  taskId: string,
  rows: { itemId: string; quantity: string }[],
): Promise<void> => {
  await trx.deleteFrom('audit_task_balances').where('task_id', '=', taskId).execute();
  for (const part of chunks(rows))
    await trx
      .insertInto('audit_task_balances')
      .values(
        part.map((g) => ({
          task_id: taskId,
          item_id: g.itemId,
          company_id: actor.companyId,
          quantity: g.quantity,
        })),
      )
      .execute();
  await trx
    .updateTable('audit_tasks')
    .set((eb) => ({
      balances_count: rows.length,
      balances_uploaded_at: new Date(),
      balances_uploaded_by: actor.userId,
      version: eb('version', '+', 1),
      updated_at: new Date(),
      updated_by: actor.userId,
    }))
    .where('id', '=', taskId)
    .where('status', '=', 'draft')
    .execute();
};
