import { IMPORT_ERRORS_CAP } from '@inventory/shared';
import type { ImportRow, ImportRowError, ParsedImport } from '@inventory/shared';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { Transaction } from 'kysely';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { searchTextOf } from './service';
import type { Actor, ItemDeps } from './service';

export interface ImportReport {
  mode: 'preview' | 'apply';
  totalRows: number;
  // صفوف صالحة ستُكتب (أو كُتبت). Valid rows that will be (or were) written.
  validRows: number;
  created: number;
  updated: number;
  // صفوف مطابقة تماماً لما هو مخزَّن فلم تُكتب. Rows identical to what is stored, so not written.
  unchanged: number;
  // أصناف مصدرها الاستيراد غائبة عن هذا الملف ستُخفى (أو أُخفيت) عند تفعيل الخيار؛ المضافة يدوياً لا تُخفى أبداً.
  // Import-sourced items absent from this file that will be (or were) hidden when the option is on; manual items never hide.
  hidden: number;
  // أصناف مخفية حاضرة في الملف ستعود للظهور. Hidden items present in the file that will reappear.
  restored: number;
  // باركودات بديلة أُضيفت (أو ستُضاف). Alternative barcodes added (or to be added).
  aliasesAdded: number;
  // صفوف أخطاؤها استُبعدت بـ skipInvalid. Rows with errors left out because of skipInvalid.
  skipped: number;
  errorsTotal: number;
  errors: ImportRowError[];
  errorsTruncated: boolean;
  ignoredColumns: string[];
  // صفوف صالحة تحمل رصيداً نظرياً في الملف؛ استيراد الأصناف وحده لا يخزّنه (لا رصيد رئيسي)،
  // ربطه بلقطة مهمة يكون باستيراد الدورة أو رفع الأرصدة. Valid rows carrying a theoretical balance;
  // the items import alone never stores it (no master balance) — binding it to a task snapshot is the
  // cycle import's or the balances upload's job.
  theoreticalBalances: number;
}

const CHUNK = 1000;
const chunks = <T>(xs: T[], n = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
const same = (a: string | null | undefined, b: string | null | undefined): boolean =>
  (a ?? null) === (b ?? null);
const sameNum = (a: string | null | undefined, b: string | null | undefined): boolean =>
  a == null || b == null ? (a ?? null) === (b ?? null) : new Decimal(a).eq(new Decimal(b));

interface Existing {
  id: string;
  barcode: string;
  sku: string | null;
  name: string;
  price: string | null;
  supplier: string | null;
  category: string | null;
  account_no: string | null;
  base_unit: string;
  tolerance_pct: string | null;
  source: 'manual' | 'import' | 'pos';
  import_hidden: boolean;
}

// الاستيراد يُنشئ الصنف أو يحدّثه بحسب الباركود، فتكراره بالملف نفسه آمن (لا يضاعف شيئاً).
// الخلية الفارغة تُبقي القيمة الحالية. معاملة واحدة: إما كل الصفوف الصالحة أو لا شيء.
// Import creates or updates an item by barcode, so re-running the same file is safe (nothing doubles).
// A blank cell keeps the current value. One transaction: all valid rows or nothing.
export const importItems = (
  deps: ItemDeps,
  actor: Actor,
  parsed: ParsedImport,
  opts: { mode: 'preview' | 'apply'; skipInvalid: boolean; hideAbsent?: boolean },
): Promise<ImportReport> =>
  withTenant(
    deps.db,
    actor,
    async ({ trx }) => (await importItemsInTrx(trx, actor, parsed, opts)).report,
  );

// قلب الاستيراد داخل معاملة قائمة، كي يشاركه استيراد الدورة ذرّياً مع ربط لقطة الأرصدة.
// يعيد أيضاً معرّف كل صنف صالح بباركوده (بعد التطبيق؛ في المعاينة الموجود فقط).
// The import core inside an open transaction, so the cycle import can share it atomically with
// binding the balance snapshot. Also returns each valid item's id by barcode (after apply; existing only in preview).
export const importItemsInTrx = async (
  trx: Transaction<Database>,
  actor: Actor,
  parsed: ParsedImport,
  opts: { mode: 'preview' | 'apply'; skipInvalid: boolean; hideAbsent?: boolean },
): Promise<{ report: ImportReport; itemIdByBarcode: Map<string, string> }> => {
  const existing = new Map<string, Existing>();
  for (const part of chunks(parsed.rows.map((r) => r.barcode))) {
    const found = await trx
      .selectFrom('items')
      .select([
        'id',
        'barcode',
        'sku',
        'name',
        'price',
        'supplier',
        'category',
        'account_no',
        'base_unit',
        'tolerance_pct',
        'source',
        'import_hidden',
      ])
      .where('barcode', 'in', part)
      .where('deleted_at', 'is', null)
      .execute();
    for (const f of found) existing.set(f.barcode, f);
  }

  // الغائب عن الملف من أصناف مصدرها الاستيراد فقط؛ اليدوي لا يُخفى أبداً.
  // Absent from the file among import-sourced items only; manual items never hide.
  const presentBarcodes = new Set(parsed.rows.map((r) => r.barcode));
  const absentRows = opts.hideAbsent
    ? await trx
        .selectFrom('items')
        .select(['id', 'barcode'])
        .where('deleted_at', 'is', null)
        .where('source', '=', 'import')
        .where('import_hidden', '=', false)
        .execute()
        .then((rows) => rows.filter((r) => !presentBarcodes.has(r.barcode)))
    : [];
  const restored = [...existing.values()].filter((e) => e.import_hidden).length;

  // باركود صنف جديد يجب ألا يكون بديلاً حيّاً لصنف آخر. A new item's barcode must not be a live alias of another item.
  const aliasTaken = new Set<string>();
  for (const part of chunks(parsed.rows.map((r) => r.barcode))) {
    const found = await trx
      .selectFrom('item_barcodes')
      .select('barcode')
      .where('barcode', 'in', part)
      .where('deleted_at', 'is', null)
      .execute();
    for (const f of found) aliasTaken.add(f.barcode);
  }

  // الباركودات البديلة المطلوبة: من يملكها الآن (صنف حيّ بها أساسياً أو بديلاً)؟ The requested alternatives: who owns them now (a live item as primary or alternative)?
  const altOwner = new Map<string, string>();
  const aliasOwner = new Map<string, string>();
  const allAlts = parsed.rows.flatMap((r) => r.altBarcodes ?? []);
  for (const part of chunks(allAlts)) {
    const prim = await trx
      .selectFrom('items')
      .select(['id', 'barcode'])
      .where('barcode', 'in', part)
      .where('deleted_at', 'is', null)
      .execute();
    for (const f of prim) altOwner.set(f.barcode, f.id);
    const als = await trx
      .selectFrom('item_barcodes')
      .select(['item_id', 'barcode'])
      .where('barcode', 'in', part)
      .where('deleted_at', 'is', null)
      .execute();
    for (const f of als) {
      altOwner.set(f.barcode, f.item_id);
      aliasOwner.set(f.barcode, f.item_id);
    }
  }

  // الرمز يجب ألا يخص صنفاً آخر. A code must not belong to a different item.
  const skuOwner = new Map<string, string>();
  for (const part of chunks(parsed.rows.flatMap((r) => (r.sku ? [r.sku.toLowerCase()] : [])))) {
    const found = await trx
      .selectFrom('items')
      .select(['barcode', 'sku'])
      .where(sql<string>`lower(sku)`, 'in', part)
      .where('deleted_at', 'is', null)
      .execute();
    for (const f of found) skuOwner.set(f.sku!.toLowerCase(), f.barcode);
  }

  // الوحدة الأساسية الجديدة ألا تطابق اسم وحدة إضافية للصنف. The new base unit must not equal one of the item's extra units.
  const unitsByItem = new Map<
    string,
    {
      id: string;
      name: string;
      factor: string;
      barcode: string | null;
      templateId: string | null;
    }[]
  >();
  const existingIds = [...existing.values()].map((e) => e.id);
  for (const part of chunks(existingIds)) {
    const us = await trx
      .selectFrom('item_units')
      .select(['id', 'item_id', 'name', 'factor', 'barcode', 'template_id'])
      .where('item_id', 'in', part)
      .execute();
    for (const u of us)
      unitsByItem.set(u.item_id, [
        ...(unitsByItem.get(u.item_id) ?? []),
        { id: u.id, name: u.name, factor: u.factor, barcode: u.barcode, templateId: u.template_id },
      ]);
  }

  // قوالب وحدات الشركة الحيّة: وحدة تعبئة مستوردة يطابق اسمها قالباً تُربط به (المعامل من الملف).
  // Live company unit templates: an imported pack unit whose name matches a template links to it (factor from the file).
  const templateByName = new Map<string, string>();
  {
    const templates = await trx
      .selectFrom('unit_templates')
      .select(['id', 'name'])
      .where('deleted_at', 'is', null)
      .execute();
    for (const t of templates) templateByName.set(t.name.toLowerCase(), t.id);
  }

  // فضاء باركود واحد: من يملك أي باركود في الملف كوحدة تعبئة لصنف حيّ؟
  // One barcode namespace: who owns any file barcode as a pack unit of a live item?
  const unitOwner = new Map<string, { itemId: string; unitName: string; itemName: string }>();
  const allCodes = parsed.rows.flatMap((r) => [
    r.barcode,
    ...(r.altBarcodes ?? []),
    ...(r.packUnits ?? []).flatMap((u) => (u.barcode ? [u.barcode] : [])),
  ]);
  for (const part of chunks(allCodes)) {
    const found = await trx
      .selectFrom('item_units as u')
      .innerJoin('items as i', 'i.id', 'u.item_id')
      .select([
        'u.barcode as barcode',
        'u.item_id as item_id',
        'u.name as unit_name',
        'i.name as item_name',
      ])
      .where('u.barcode', 'in', part)
      .where('i.deleted_at', 'is', null)
      .execute();
    for (const f of found)
      if (f.barcode)
        unitOwner.set(f.barcode, {
          itemId: f.item_id,
          unitName: f.unit_name,
          itemName: f.item_name,
        });
  }

  const dbErrors: ImportRowError[] = [];
  const toWrite: { row: ImportRow; existing: Existing | undefined; missingAlts: string[] }[] = [];
  let unchanged = 0;
  for (const row of parsed.rows) {
    const cur = existing.get(row.barcode);
    if (aliasTaken.has(row.barcode) && !cur) {
      dbErrors.push({
        line: row.line,
        field: 'barcode',
        code: 'BARCODE_TAKEN',
        message: 'This barcode is an alternative barcode of another item',
      });
      continue;
    }
    const owner = row.sku ? skuOwner.get(row.sku.toLowerCase()) : undefined;
    if (owner !== undefined && owner !== row.barcode) {
      dbErrors.push({
        line: row.line,
        field: 'sku',
        code: 'SKU_TAKEN',
        message: 'This code belongs to another item',
      });
      continue;
    }
    if (
      cur &&
      row.baseUnit &&
      unitsByItem.get(cur.id)?.some((u) => u.name.toLowerCase() === row.baseUnit!.toLowerCase())
    ) {
      dbErrors.push({
        line: row.line,
        field: 'baseUnit',
        code: 'BASE_UNIT_CONFLICT',
        message: 'The base unit repeats one of the item units',
      });
      continue;
    }
    const taken = (row.altBarcodes ?? []).find((a) => {
      const o = altOwner.get(a);
      return o !== undefined && o !== cur?.id;
    });
    if (taken !== undefined) {
      dbErrors.push({
        line: row.line,
        field: 'barcodes',
        code: 'BARCODE_TAKEN',
        message: `The barcode ${taken} belongs to another item`,
      });
      continue;
    }
    // الباركود الأساسي أو البديل لا يكون باركود وحدة تعبئة قائماً.
    // The primary or an alternative barcode must not be an existing pack-unit barcode.
    const primaryUnit = unitOwner.get(row.barcode);
    if (primaryUnit && primaryUnit.itemId !== cur?.id) {
      dbErrors.push({
        line: row.line,
        field: 'barcode',
        code: 'BARCODE_TAKEN',
        message: `This barcode is the pack unit "${primaryUnit.unitName}" of the item "${primaryUnit.itemName}"`,
      });
      continue;
    }
    const altUnit = (row.altBarcodes ?? []).find((a) => unitOwner.has(a));
    if (altUnit !== undefined) {
      const o = unitOwner.get(altUnit)!;
      dbErrors.push({
        line: row.line,
        field: 'barcodes',
        code: 'BARCODE_TAKEN',
        message: `The barcode ${altUnit} is the pack unit "${o.unitName}" of the item "${o.itemName}"`,
      });
      continue;
    }
    // باركود التعبئة لا يصطدم بصنف/بديل/وحدة أخرى، ولا باسم يخالف الوحدة الأساسية القائمة.
    // A pack barcode must not collide with an item/alias/other unit, nor its name with the stored base unit.
    let packError: ImportRowError | null = null;
    for (const pu of row.packUnits ?? []) {
      if (cur && pu.name.toLowerCase() === (row.baseUnit ?? cur.base_unit).toLowerCase()) {
        packError = {
          line: row.line,
          field: 'packUnit',
          code: 'BASE_UNIT_CONFLICT',
          message: 'A pack unit cannot repeat the base unit name',
        };
        break;
      }
      if (!pu.barcode) continue;
      const prim = altOwner.get(pu.barcode);
      if (prim !== undefined) {
        packError = {
          line: row.line,
          field: 'packBarcode',
          code: 'BARCODE_TAKEN',
          message: `The pack barcode ${pu.barcode} belongs to another item or alias`,
        };
        break;
      }
      const uo = unitOwner.get(pu.barcode);
      if (uo && !(uo.itemId === cur?.id && uo.unitName.toLowerCase() === pu.name.toLowerCase())) {
        packError = {
          line: row.line,
          field: 'packBarcode',
          code: 'BARCODE_TAKEN',
          message: `The pack barcode ${pu.barcode} is the pack unit "${uo.unitName}" of the item "${uo.itemName}"`,
        };
        break;
      }
    }
    if (packError) {
      dbErrors.push(packError);
      continue;
    }
    const missingAlts = (row.altBarcodes ?? []).filter(
      (a) => cur === undefined || aliasOwner.get(a) !== cur.id,
    );
    const packUnchanged =
      !row.packUnits ||
      row.packUnits.every((pu) => {
        const have = unitsByItem
          .get(cur?.id ?? '')
          ?.find((u) => u.name.toLowerCase() === pu.name.toLowerCase());
        const templateId = templateByName.get(pu.name.toLowerCase());
        return (
          have !== undefined &&
          sameNum(pu.factor, have.factor) &&
          (pu.barcode === undefined || pu.barcode === have.barcode) &&
          // ربط قالب مطابق ناقص يُعدّ تغييراً فيُكتب. A missing matching-template link counts as a change.
          (templateId === undefined || have.templateId === templateId)
        );
      });
    if (
      cur &&
      !cur.import_hidden &&
      missingAlts.length === 0 &&
      packUnchanged &&
      row.name === cur.name &&
      (row.sku === undefined || same(row.sku, cur.sku)) &&
      (row.price === undefined || sameNum(row.price, cur.price)) &&
      (row.supplier === undefined || same(row.supplier, cur.supplier)) &&
      (row.category === undefined || same(row.category, cur.category)) &&
      (row.accountNo === undefined || same(row.accountNo, cur.account_no)) &&
      (row.baseUnit === undefined || row.baseUnit === cur.base_unit) &&
      (row.tolerancePct === undefined || sameNum(row.tolerancePct, cur.tolerance_pct))
    ) {
      unchanged += 1;
      continue;
    }
    toWrite.push({ row, existing: cur, missingAlts });
  }

  const allErrors = [...parsed.errors, ...dbErrors].sort((a, b) => a.line - b.line);
  const aliasesPlanned = toWrite.reduce((n, w) => n + w.missingAlts.length, 0);
  const report = (
    counts: Pick<ImportReport, 'created' | 'updated' | 'aliasesAdded'>,
  ): ImportReport => ({
    mode: opts.mode,
    totalRows: parsed.totalRows,
    validRows: toWrite.length + unchanged,
    ...counts,
    unchanged,
    hidden: absentRows.length,
    restored,
    skipped: opts.skipInvalid ? allErrors.length : 0,
    errorsTotal: allErrors.length,
    errors: allErrors.slice(0, IMPORT_ERRORS_CAP),
    errorsTruncated: allErrors.length > IMPORT_ERRORS_CAP,
    ignoredColumns: parsed.ignoredColumns,
    theoreticalBalances: parsed.rows.filter((r) => r.theoreticalBalance !== undefined).length,
  });

  const created = toWrite.filter((w) => !w.existing).length;
  const updated = toWrite.length - created;

  if (opts.mode === 'preview')
    return {
      report: report({ created, updated, aliasesAdded: aliasesPlanned }),
      itemIdByBarcode: new Map([...existing.values()].map((e) => [e.barcode, e.id])),
    };

  if (allErrors.length > 0 && !opts.skipInvalid)
    throw new AppError(
      'IMPORT_INVALID',
      422,
      'The file has invalid rows; nothing was imported',
      report({ created: 0, updated: 0, aliasesAdded: 0 }),
    );

  for (const part of chunks(toWrite)) {
    const values = part.map(({ row, existing: cur }) => {
      // دمج القيمة الجديدة مع الحالية في التطبيق كي يُحسب نص البحث من القيم النهائية.
      // Merge new with current in the app so search text is computed from the final values.
      const m = {
        barcode: row.barcode,
        name: row.name,
        sku: row.sku ?? cur?.sku ?? null,
        price: row.price ?? cur?.price ?? null,
        supplier: row.supplier ?? cur?.supplier ?? null,
        category: row.category ?? cur?.category ?? null,
        account_no: row.accountNo ?? cur?.account_no ?? null,
        base_unit: row.baseUnit ?? cur?.base_unit ?? 'قطعة',
        tolerance_pct: row.tolerancePct ?? cur?.tolerance_pct ?? null,
      };
      return {
        id: cur?.id ?? newId(),
        company_id: actor.companyId,
        ...m,
        search_text: searchTextOf({ ...m }),
        source: cur ? cur.source : ('import' as const),
        import_hidden: false,
        last_imported_at: new Date(),
        created_by: actor.userId,
        updated_by: actor.userId,
        deleted_at: null,
      };
    });
    try {
      await trx
        .insertInto('items')
        .values(values)
        .onConflict((oc) =>
          oc
            .columns(['company_id', 'barcode'])
            .where('deleted_at', 'is', null)
            .doUpdateSet((eb) => ({
              name: eb.ref('excluded.name'),
              sku: eb.ref('excluded.sku'),
              search_text: eb.ref('excluded.search_text'),
              price: eb.ref('excluded.price'),
              supplier: eb.ref('excluded.supplier'),
              category: eb.ref('excluded.category'),
              account_no: eb.ref('excluded.account_no'),
              base_unit: eb.ref('excluded.base_unit'),
              tolerance_pct: eb.ref('excluded.tolerance_pct'),
              import_hidden: false,
              last_imported_at: eb.ref('excluded.last_imported_at'),
              version: sql`items.version + 1`,
              updated_at: sql`now()`,
              updated_by: eb.ref('excluded.updated_by'),
            })),
        )
        .execute();
    } catch (err) {
      // سباق نادر: رمز أُخذ بعد الفحص. A rare race: a code taken after the check.
      if ((err as { code?: string }).code === '23505')
        throw new AppError('IMPORT_CONFLICT', 409, 'A concurrent change conflicts; retry');
      throw err;
    }
  }

  // الباركودات البديلة بعد إنشاء الأصناف كي يتوفر معرّفها. The alternatives after the items exist, so their ids are known.
  const wanted = toWrite.filter((w) => w.missingAlts.length > 0);
  for (const part of chunks(wanted)) {
    const ids = new Map<string, string>();
    const found = await trx
      .selectFrom('items')
      .select(['id', 'barcode'])
      .where(
        'barcode',
        'in',
        part.map((w) => w.row.barcode),
      )
      .where('deleted_at', 'is', null)
      .execute();
    for (const f of found) ids.set(f.barcode, f.id);
    const values = part.flatMap((w) =>
      w.missingAlts.map((barcode) => ({
        id: newId(),
        company_id: actor.companyId,
        item_id: ids.get(w.row.barcode) as string,
        barcode,
        created_by: actor.userId,
        updated_by: actor.userId,
        deleted_at: null,
      })),
    );
    for (const vs of chunks(values)) {
      try {
        await trx.insertInto('item_barcodes').values(vs).execute();
      } catch (err) {
        if ((err as { code?: string }).code === '23505')
          throw new AppError('IMPORT_CONFLICT', 409, 'A concurrent change conflicts; retry');
        throw err;
      }
    }
  }
  // وحدات التعبئة بعد الأصناف: مطابقة بالاسم وتحديث في المكان فتبقى الهوية، وإدراج الجديد.
  // Pack units after the items: match by name and update in place so identity stays, insert the new.
  const withPacks = toWrite.filter((w) => (w.row.packUnits?.length ?? 0) > 0);
  for (const part of chunks(withPacks)) {
    const ids = new Map<string, string>();
    const found = await trx
      .selectFrom('items')
      .select(['id', 'barcode'])
      .where(
        'barcode',
        'in',
        part.map((w) => w.row.barcode),
      )
      .where('deleted_at', 'is', null)
      .execute();
    for (const f of found) ids.set(f.barcode, f.id);
    for (const w of part) {
      const itemId = ids.get(w.row.barcode) as string;
      const have = unitsByItem.get(itemId) ?? [];
      for (const pu of w.row.packUnits ?? []) {
        const hit = have.find((u) => u.name.toLowerCase() === pu.name.toLowerCase());
        // قالب مطابق بالاسم يُربط؛ بلا قالب يبقى الربط القائم كما هو. A name-matched template links; without one the existing link stays.
        const templateId = templateByName.get(pu.name.toLowerCase());
        try {
          if (hit)
            await trx
              .updateTable('item_units')
              .set({
                name: pu.name,
                factor: pu.factor,
                // الخلية الفارغة تُبقي الباركود الحالي. A blank cell keeps the current barcode.
                ...(pu.barcode !== undefined ? { barcode: pu.barcode } : {}),
                ...(templateId !== undefined ? { template_id: templateId } : {}),
              })
              .where('id', '=', hit.id)
              .execute();
          else
            await trx
              .insertInto('item_units')
              .values({
                id: newId(),
                company_id: actor.companyId,
                item_id: itemId,
                name: pu.name,
                factor: pu.factor,
                barcode: pu.barcode ?? null,
                template_id: templateId ?? null,
                created_by: actor.userId,
              })
              .execute();
        } catch (err) {
          if ((err as { code?: string }).code === '23505')
            throw new AppError('IMPORT_CONFLICT', 409, 'A concurrent change conflicts; retry');
          throw err;
        }
      }
    }
  }
  // الحاضر المطابق يُلمس بوقت الاستيراد ويعود ظاهراً؛ والغائب المستورد يُخفى إن فُعّل الخيار.
  // Present-but-unchanged rows are stamped and unhidden; absent import-sourced rows hide when opted in.
  const presentIds = [...existing.values()].map((e) => e.id);
  for (const part of chunks(presentIds))
    await trx
      .updateTable('items')
      .set({ import_hidden: false, last_imported_at: new Date() })
      .where('id', 'in', part)
      .execute();
  for (const part of chunks(absentRows.map((r) => r.id)))
    await trx
      .updateTable('items')
      .set({ import_hidden: true, updated_at: new Date(), updated_by: actor.userId })
      .where('id', 'in', part)
      .execute();
  // معرّفات كل الصفوف الصالحة بعد الكتابة (جديدة ومحدَّثة ومطابقة) لربط الأرصدة بها.
  // Ids of every valid row after writing (created, updated and unchanged) so balances can bind to them.
  const itemIdByBarcode = new Map<string, string>();
  for (const part of chunks(parsed.rows.map((r) => r.barcode))) {
    const found = await trx
      .selectFrom('items')
      .select(['id', 'barcode'])
      .where('barcode', 'in', part)
      .where('deleted_at', 'is', null)
      .execute();
    for (const f of found) itemIdByBarcode.set(f.barcode, f.id);
  }
  return { report: report({ created, updated, aliasesAdded: aliasesPlanned }), itemIdByBarcode };
};
