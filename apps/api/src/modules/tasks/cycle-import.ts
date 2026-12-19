import {
  IMPORT_ERRORS_CAP,
  ImportFileError,
  guessImportField,
  inScope,
  isEditable,
  parseItemsRows,
} from '@inventory/shared';
import type { CsvRow, ImportRowError } from '@inventory/shared';
import { withTenant } from '../../db';
import { AppError } from '../../errors';
import { importItemsInTrx } from '../items/import';
import type { ImportReport } from '../items/import';
import { bindSnapshot } from './balances';
import { loadVisible } from './service';
import { loadTaskScope } from './task-scope';
import type { Actor, TaskDeps } from './service';

// استيراد الدورة: ملف المحاسبة الواحد (CSV أو Excel، الأعمدة الـ13) يُنشئ/يحدّث الأصناف ويربط
// لقطة أرصدتها النظرية بالمهمة المسودة في معاملة واحدة، فلا تتكرر كارثة «أرصدة موجودة لم تُربط».
// The cycle import: the one accounting file (CSV or Excel, the 13 columns) creates/updates the items
// and binds their theoretical-balance snapshot to the draft task in a single transaction, so the
// "balances existed but were never linked" fault cannot recur.
export interface CycleImportReport extends ImportReport {
  // أرصدة ستُربط (أو رُبطت) بلقطة المهمة. Balances that will be (or were) bound to the task snapshot.
  balancesBound: number;
}

export const cycleImport = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  table: CsvRow[],
  opts: { mode: 'preview' | 'apply'; skipInvalid: boolean; hideAbsent?: boolean },
): Promise<CycleImportReport> => {
  const header = table[0];
  if (!header || !header.cells.some((h) => guessImportField(h) === 'theoreticalBalance'))
    throw new ImportFileError(
      'MISSING_COLUMNS',
      'The cycle file needs the theoretical-balance column (الرصيد النظري)',
      { missing: ['theoreticalBalance'] },
    );
  const parsed = parseItemsRows(table);
  // رصيد فارغ في ملف دورة = غير مربوط لا صفر؛ خطأ في سطره. A blank balance in a cycle file is unlinked, not zero; an error on its line.
  const balanceErrors: ImportRowError[] = parsed.rows
    .filter((r) => r.theoreticalBalance === undefined)
    .map((r) => ({
      line: r.line,
      field: 'theoreticalBalance' as const,
      code: 'REQUIRED',
      message: 'Theoretical balance is required in a cycle file (blank is not zero)',
    }));
  const rows = parsed.rows.filter((r) => r.theoreticalBalance !== undefined);
  const usable = { ...parsed, rows, errors: [...parsed.errors, ...balanceErrors] };

  return withTenant(deps.db, actor, async ({ trx }) => {
    const task = await loadVisible(trx, actor, taskId, true);
    if (!isEditable(task.status))
      throw new AppError(
        'TASK_NOT_EDITABLE',
        409,
        'The cycle file can only be imported into a draft task',
        { status: task.status },
      );

    // نطاق المهمة (فئات/موردون/قائمة أصناف): قيمة الصف إن حضرت وإلا المخزَّنة،
    // والصنف الجديد الذي لا معرّف له بعد لا يطابق قائمة أصناف صريحة.
    // Task scope (categories/suppliers/item list): the row's value when present, else
    // the stored one; a brand-new item with no id yet never matches an explicit item list.
    const scope = await loadTaskScope(trx, task);
    const scopeErrors: ImportRowError[] = [];
    const inScopeRows = [];
    const existing = new Map<
      string,
      { id: string; category: string | null; supplier: string | null }
    >();
    for (let i = 0; i < rows.length; i += 1000) {
      const part = rows.slice(i, i + 1000).map((r) => r.barcode);
      const found = await trx
        .selectFrom('items')
        .select(['id', 'barcode', 'category', 'supplier'])
        .where('barcode', 'in', part)
        .where('deleted_at', 'is', null)
        .execute();
      for (const f of found) existing.set(f.barcode, f);
      // البديل وباركود التعبئة يحلّان لصنفهما كما في الأرصدة. An alias or pack barcode resolves to its item, as in balances.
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
      for (const f of viaAlias) if (!existing.has(f.barcode)) existing.set(f.barcode, f);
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
      for (const f of viaUnit)
        if (f.barcode && !existing.has(f.barcode)) existing.set(f.barcode, f);
    }
    for (const r of rows) {
      const cur = existing.get(r.barcode);
      const category = r.category ?? cur?.category ?? null;
      const supplier = r.supplier ?? cur?.supplier ?? null;
      if (!inScope(scope, { id: cur?.id ?? null, category, supplier }))
        scopeErrors.push({
          line: r.line,
          field: null,
          code: 'ITEM_OUT_OF_SCOPE',
          message: 'The item is outside the task scope',
        });
      else inScopeRows.push(r);
    }

    const { report, itemIdByBarcode } = await importItemsInTrx(
      trx,
      actor,
      { ...usable, rows: inScopeRows },
      opts,
    );
    const allErrors = [...report.errors, ...scopeErrors, ...balanceErrors].sort(
      (a, b) => a.line - b.line,
    );
    const errorsTotal = report.errorsTotal + scopeErrors.length + balanceErrors.length;
    const combined: CycleImportReport = {
      ...report,
      totalRows: parsed.totalRows,
      skipped: opts.skipInvalid ? errorsTotal : 0,
      errorsTotal,
      errors: allErrors.slice(0, IMPORT_ERRORS_CAP),
      errorsTruncated: errorsTotal > IMPORT_ERRORS_CAP,
      balancesBound: 0,
    };

    if (opts.mode === 'preview') {
      // المعاينة تعدّ ما سيُربط من الصفوف الصالحة فعلاً. Preview counts what will really bind from the valid rows.
      combined.balancesBound = report.validRows;
      return combined;
    }
    if (errorsTotal > 0 && !opts.skipInvalid)
      throw new AppError(
        'IMPORT_INVALID',
        422,
        'The file has invalid rows; nothing was imported',
        combined,
      );
    // صفوف أخطاء قاعدة البيانات لا تُربط ولو وُجد باركودها لصنف آخر. Database-error rows never bind, even if their barcode exists on another item.
    const errorLines = new Set(report.errors.map((e) => e.line));
    const bound = inScopeRows
      .filter((r) => !errorLines.has(r.line))
      .flatMap((r) => {
        const itemId = itemIdByBarcode.get(r.barcode);
        return itemId && r.theoreticalBalance !== undefined
          ? [{ itemId, quantity: r.theoreticalBalance }]
          : [];
      });
    if (bound.length === 0)
      throw new AppError('IMPORT_EMPTY', 422, 'No valid rows to import', combined);
    await bindSnapshot(trx, actor, taskId, bound);
    combined.balancesBound = bound.length;
    return combined;
  });
};
