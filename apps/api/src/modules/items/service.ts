import {
  escapeLike,
  itemsToCsv,
  normalizeSearch,
  offsetOf,
  pageMeta,
  searchTerms,
} from '@inventory/shared';
import type {
  ApplyUnitTemplateInput,
  BulkDeleteItemsInput,
  CreateItemInput,
  CreateUnitTemplateInput,
  ItemListQuery,
  PageMeta,
  UpdateItemInput,
  UpdateUnitTemplateInput,
} from '@inventory/shared';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { Kysely, Transaction } from 'kysely';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';

export interface Actor {
  companyId: string;
  userId: string;
}
export interface ItemDeps {
  db: Kysely<Database>;
}

export interface ItemView {
  id: string;
  barcode: string;
  sku: string | null;
  name: string;
  price: string | null;
  supplier: string | null;
  category: string | null;
  accountNo: string | null;
  baseUnit: string;
  tolerancePct: string | null;
  active: boolean;
  source: 'manual' | 'import' | 'pos';
  importHidden: boolean;
  version: number;
  units: {
    id: string;
    name: string;
    factor: string;
    barcode: string | null;
    templateId: string | null;
  }[];
  // الوحدة التي طابق باركودها البحث (by-barcode فقط). The unit whose barcode matched (by-barcode only).
  matchedUnit?: { id: string; name: string; factor: string; barcode: string } | null;
  // باركودات بديلة. Alternative barcodes.
  barcodes: { id: string; barcode: string }[];
  createdAt: string;
}

type Trx = Transaction<Database>;
const notFound = (): AppError => new AppError('NOT_FOUND', 404, 'Item not found');
const isUnique = (err: unknown): { constraint?: string } | null =>
  (err as { code?: string }).code === '23505' ? (err as { constraint?: string }) : null;

// numeric يُعاد بصيغة موحّدة (بلا أصفار زائدة) كي يتطابق ما يُرسل وما يُستلم.
// numeric is returned normalised (no trailing zeros) so what is sent equals what is received.
const dec = (v: string | null): string | null => (v === null ? null : new Decimal(v).toFixed());

type ItemRow = Awaited<ReturnType<typeof loadRows>>[number];

const loadRows = (trx: Trx, ids: string[]) =>
  trx
    .selectFrom('items')
    .selectAll()
    .where('id', 'in', ids)
    .where('deleted_at', 'is', null)
    .execute();

const toViews = async (trx: Trx, rows: ItemRow[]): Promise<ItemView[]> => {
  if (rows.length === 0) return [];
  const units = await trx
    .selectFrom('item_units')
    .select(['id', 'item_id', 'name', 'factor', 'barcode', 'template_id'])
    .where(
      'item_id',
      'in',
      rows.map((r) => r.id),
    )
    .orderBy('factor')
    .execute();
  const aliases = await trx
    .selectFrom('item_barcodes')
    .select(['id', 'item_id', 'barcode'])
    .where(
      'item_id',
      'in',
      rows.map((r) => r.id),
    )
    .where('deleted_at', 'is', null)
    .orderBy('created_at')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    barcode: r.barcode,
    sku: r.sku,
    name: r.name,
    price: dec(r.price),
    supplier: r.supplier,
    category: r.category,
    accountNo: r.account_no,
    baseUnit: r.base_unit,
    tolerancePct: dec(r.tolerance_pct),
    active: r.active,
    source: r.source,
    importHidden: r.import_hidden,
    version: r.version,
    units: units
      .filter((u) => u.item_id === r.id)
      .map((u) => ({
        id: u.id,
        name: u.name,
        factor: dec(u.factor)!,
        barcode: u.barcode,
        templateId: u.template_id,
      })),
    barcodes: aliases
      .filter((a) => a.item_id === r.id)
      .map((a) => ({ id: a.id, barcode: a.barcode })),
    createdAt: new Date(r.created_at).toISOString(),
  }));
};

// نص البحث يجمع ما يبحث عنه المستخدم: الباركود والرمز والاسم والفئة والمورد.
// The search text gathers what users look for: barcode, code, name, category and supplier.
export const searchTextOf = (v: {
  barcode: string;
  sku?: string | null | undefined;
  name: string;
  category?: string | null | undefined;
  supplier?: string | null | undefined;
}): string =>
  normalizeSearch([v.barcode, v.sku, v.name, v.category, v.supplier].filter(Boolean).join(' '));

const mapUnique = (err: unknown): never => {
  const u = isUnique(err);
  if (u?.constraint === 'items_company_barcode_uq')
    throw new AppError('BARCODE_TAKEN', 409, 'An item with this barcode already exists');
  if (u?.constraint === 'items_company_sku_uq')
    throw new AppError('SKU_TAKEN', 409, 'An item with this code already exists');
  throw err;
};

// فضاء باركود واحد داخل الشركة: صنف حيّ أو بديل حيّ أو باركود وحدة تعبئة لصنف حيّ.
// One barcode namespace per company: a live item, a live alias, or a pack-unit barcode of a live item.
// يعيد وصف المالك لرسالة تصادم مفهومة، أو null إن كان الباركود حراً.
// Returns an owner description for an understandable collision message, or null when the barcode is free.
export const barcodeConflict = async (
  trx: Trx,
  barcode: string,
  except: { itemPrimaryId?: string | undefined; unitId?: string | undefined } = {},
): Promise<string | null> => {
  let items = trx
    .selectFrom('items')
    .select(['id', 'name'])
    .where('barcode', '=', barcode)
    .where('deleted_at', 'is', null);
  if (except.itemPrimaryId) items = items.where('id', '!=', except.itemPrimaryId);
  const item = await items.executeTakeFirst();
  if (item) return `the item "${item.name}"`;
  const alias = await trx
    .selectFrom('item_barcodes as b')
    .innerJoin('items as i', 'i.id', 'b.item_id')
    .select('i.name as item_name')
    .where('b.barcode', '=', barcode)
    .where('b.deleted_at', 'is', null)
    .where('i.deleted_at', 'is', null)
    .executeTakeFirst();
  if (alias) return `an alternative barcode of the item "${alias.item_name}"`;
  let units = trx
    .selectFrom('item_units as u')
    .innerJoin('items as i', 'i.id', 'u.item_id')
    .select(['u.name as unit_name', 'i.name as item_name'])
    .where('u.barcode', '=', barcode)
    .where('i.deleted_at', 'is', null);
  if (except.unitId) units = units.where('u.id', '!=', except.unitId);
  const unit = await units.executeTakeFirst();
  if (unit) return `the pack unit "${unit.unit_name}" of the item "${unit.item_name}"`;
  return null;
};

// هل الباركود مستعمل في فضاء الشركة (يُستثنى صنف بعينه عند تعديل باركوده الأساسي).
// Is the barcode in use in the company namespace (one item excluded when it edits its own primary barcode).
export const barcodeInUse = async (
  trx: Trx,
  barcode: string,
  exceptItemId?: string,
): Promise<boolean> =>
  (await barcodeConflict(trx, barcode, { itemPrimaryId: exceptItemId })) !== null;

// معرّف الصنف الحيّ صاحب الباركود (أساسياً أو بديلاً أو وحدة تعبئة)، أو null.
// The live item owning the barcode (primary, alias, or pack unit), or null.
export const itemIdByBarcode = async (trx: Trx, barcode: string): Promise<string | null> => {
  const own = await trx
    .selectFrom('items')
    .select('id')
    .where('barcode', '=', barcode)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (own) return own.id;
  const alias = await trx
    .selectFrom('item_barcodes')
    .select('item_id')
    .where('barcode', '=', barcode)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (alias) return alias.item_id;
  const unit = await trx
    .selectFrom('item_units as u')
    .innerJoin('items as i', 'i.id', 'u.item_id')
    .select('u.item_id as item_id')
    .where('u.barcode', '=', barcode)
    .where('i.deleted_at', 'is', null)
    .executeTakeFirst();
  return unit?.item_id ?? null;
};

const barcodeTaken = (owner?: string | null): AppError =>
  new AppError(
    'BARCODE_TAKEN',
    409,
    owner
      ? `This barcode is already used by ${owner}`
      : 'This barcode is already used by an item, an alias, or a pack unit',
  );

// يرفض الباركود إن كان محجوزاً في فضاء الشركة، برسالة تسمّي المالك.
// Rejects the barcode when reserved in the company namespace, naming the owner.
const assertBarcodeFree = async (
  trx: Trx,
  barcode: string,
  except: { itemPrimaryId?: string | undefined; unitId?: string | undefined } = {},
): Promise<void> => {
  const owner = await barcodeConflict(trx, barcode, except);
  if (owner) throw barcodeTaken(owner);
};

// يضيف باركوداً بديلاً لصنف حيّ (داخل معاملة قائمة). Adds an alternative barcode to a live item (inside an existing transaction).
export const addAliasInTrx = async (
  trx: Trx,
  actor: Actor,
  itemId: string,
  barcode: string,
): Promise<{ id: string }> => {
  const item = await trx
    .selectFrom('items')
    .select('id')
    .where('id', '=', itemId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!item) throw notFound();
  await assertBarcodeFree(trx, barcode);
  const id = newId();
  try {
    await trx
      .insertInto('item_barcodes')
      .values({
        id,
        company_id: actor.companyId,
        item_id: itemId,
        barcode,
        created_by: actor.userId,
        updated_by: actor.userId,
        deleted_at: null,
      })
      .execute();
  } catch (err) {
    if (isUnique(err)?.constraint === 'item_barcodes_company_barcode_uq') throw barcodeTaken();
    throw err;
  }
  return { id };
};

// يضيف وحدة تعبئة بباركودها لصنف حيّ (ربط Pending كوحدة تعبئة): فضاء الباركود
// الواحد يُفحص كما في البديل، واسم الوحدة لا يكرر الأساسي ولا وحدة قائمة.
// Adds a pack unit with its barcode to a live item (linking a pending item as a pack
// unit): the one barcode namespace is checked as for an alias, and the unit name must
// not repeat the base unit or an existing unit.
export const addPackUnitInTrx = async (
  trx: Trx,
  actor: Actor,
  itemId: string,
  unit: { name: string; factor: string; barcode?: string | null; templateId?: string | null },
): Promise<{ id: string }> => {
  const item = await trx
    .selectFrom('items')
    .select(['id', 'base_unit'])
    .where('id', '=', itemId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!item) throw notFound();
  if (unit.name.toLowerCase() === item.base_unit.toLowerCase())
    throw new AppError('VALIDATION_ERROR', 400, 'A unit cannot repeat the base unit name');
  const clash = await trx
    .selectFrom('item_units')
    .select('id')
    .where('item_id', '=', itemId)
    .where(sql<boolean>`lower(name) = ${unit.name.toLowerCase()}`)
    .executeTakeFirst();
  if (clash) throw new AppError('VALIDATION_ERROR', 400, 'Duplicate unit names');
  if (unit.barcode) await assertBarcodeFree(trx, unit.barcode);
  const id = newId();
  try {
    await trx
      .insertInto('item_units')
      .values({
        id,
        company_id: actor.companyId,
        item_id: itemId,
        name: unit.name,
        factor: unit.factor,
        barcode: unit.barcode ?? null,
        template_id: unit.templateId ?? null,
        created_by: actor.userId,
      })
      .execute();
  } catch (err) {
    if (isUnique(err)?.constraint === 'item_units_company_barcode_uq') throw barcodeTaken();
    if (isUnique(err)?.constraint === 'item_units_item_name_uq')
      throw new AppError('VALIDATION_ERROR', 400, 'Duplicate unit names');
    throw err;
  }
  return { id };
};

export const addItemBarcode = (
  deps: ItemDeps,
  actor: Actor,
  itemId: string,
  barcode: string,
): Promise<ItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    await addAliasInTrx(trx, actor, itemId, barcode);
    return (await toViews(trx, await loadRows(trx, [itemId])))[0]!;
  });

export const removeItemBarcode = (
  deps: ItemDeps,
  actor: Actor,
  itemId: string,
  barcodeId: string,
): Promise<ItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const done = await trx
      .updateTable('item_barcodes')
      .set({ deleted_at: new Date(), updated_at: new Date(), updated_by: actor.userId })
      .where('id', '=', barcodeId)
      .where('item_id', '=', itemId)
      .where('deleted_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!done) throw notFound();
    const view = (await toViews(trx, await loadRows(trx, [itemId])))[0];
    if (!view) throw notFound();
    return view;
  });

type UnitInput = {
  id?: string | undefined;
  name: string;
  factor: string;
  barcode?: string | null | undefined;
  templateId?: string | null | undefined;
};

// كتابة الوحدات بهوية ثابتة: مطابقة بالمعرّف أو الاسم وتحديث في المكان، إدراج الجديد فقط،
// ورفض حذف وحدة تشير إليها سجلات عدّ. Stable unit identity: match by id or name and update
// in place, insert only the new, and refuse deleting a unit that count records reference.
const writeUnits = async (
  trx: Trx,
  actor: Actor,
  itemId: string,
  units: UnitInput[],
): Promise<void> => {
  // قالب مختار من القائمة المنسدلة يجب أن يكون قالباً حياً في هذه الشركة (RLS يحصر الرؤية).
  // A template chosen from the dropdown must be a live template of this company (RLS scopes visibility).
  const wantedTemplates = [...new Set(units.map((u) => u.templateId).filter(Boolean))] as string[];
  if (wantedTemplates.length > 0) {
    const found = await trx
      .selectFrom('unit_templates')
      .select('id')
      .where('id', 'in', wantedTemplates)
      .where('deleted_at', 'is', null)
      .execute();
    if (found.length !== wantedTemplates.length)
      throw new AppError('VALIDATION_ERROR', 400, 'Unit template not found');
  }
  const existing = await trx
    .selectFrom('item_units')
    .selectAll()
    .where('item_id', '=', itemId)
    .execute();
  const byId = new Map(existing.map((u) => [u.id, u]));
  const byName = new Map(existing.map((u) => [u.name.toLowerCase(), u]));
  const matched = new Map<string, UnitInput>();
  for (const u of units) {
    const hit = u.id ? byId.get(u.id) : byName.get(u.name.toLowerCase());
    if (u.id && !hit)
      throw new AppError('VALIDATION_ERROR', 400, `Unit "${u.name}" does not belong to this item`);
    if (hit) {
      if (matched.has(hit.id))
        throw new AppError('VALIDATION_ERROR', 400, `Unit "${u.name}" is listed twice`);
      matched.set(hit.id, u);
    }
  }
  // حذف وحدة مرجعية بسجلات عدّ يمحو معنى التاريخ: يُرفض صراحة.
  // Deleting a unit referenced by count records would erase history's meaning: refused explicitly.
  const removed = existing.filter((u) => !matched.has(u.id));
  if (removed.length > 0) {
    const used = await trx
      .selectFrom('audit_records')
      .select('unit_id')
      .where(
        'unit_id',
        'in',
        removed.map((u) => u.id),
      )
      .executeTakeFirst();
    if (used) {
      const name = removed.find((u) => u.id === used.unit_id)?.name ?? '';
      throw new AppError(
        'UNIT_IN_USE',
        409,
        `The unit "${name}" has count records and cannot be removed`,
      );
    }
    await trx
      .deleteFrom('item_units')
      .where(
        'id',
        'in',
        removed.map((u) => u.id),
      )
      .execute();
  }
  // تحرير باركودات الوحدات المتغيرة أولاً كي ينجح تبديل باركودين داخل الصنف نفسه.
  // Free changing unit barcodes first so swapping two barcodes within the item succeeds.
  for (const [unitId, u] of matched) {
    const hit = byId.get(unitId)!;
    if (u.barcode !== undefined && u.barcode !== hit.barcode)
      await trx.updateTable('item_units').set({ barcode: null }).where('id', '=', unitId).execute();
  }
  // باركودات الوحدات داخل فضاء الشركة، عدا الوحدة نفسها عند بقائها. Unit barcodes live in the
  // company namespace, except the unit itself when it keeps its barcode.
  for (const u of units) {
    if (!u.barcode) continue;
    const hit = u.id ? byId.get(u.id) : byName.get(u.name.toLowerCase());
    await assertBarcodeFree(trx, u.barcode, { unitId: hit?.id });
  }
  for (const u of units) {
    const hit = u.id ? byId.get(u.id) : byName.get(u.name.toLowerCase());
    const barcode = u.barcode === undefined ? (hit?.barcode ?? null) : u.barcode;
    try {
      if (hit) {
        // تغيير المعامل مسموح (base_quantity مجمّدة في السجل) لكنه يُسجَّل تدقيقياً.
        // A factor change is allowed (base_quantity is frozen in the record) but audit-logged.
        if (!new Decimal(hit.factor).eq(new Decimal(u.factor)))
          await recordAudit(trx, actor, {
            action: 'item.unit_factor_change',
            entityType: 'item',
            entityId: itemId,
            details: { unitId: hit.id, unitName: u.name, from: dec(hit.factor), to: u.factor },
          });
        await trx
          .updateTable('item_units')
          .set({
            name: u.name,
            factor: u.factor,
            barcode,
            // غياب templateId يبقي الربط القائم؛ null يفكّه صراحة (وحدة حالية بلا قالب).
            // Omitting templateId keeps the existing link; null unlinks explicitly (a current unit with no template).
            ...(u.templateId !== undefined ? { template_id: u.templateId } : {}),
          })
          .where('id', '=', hit.id)
          .execute();
      } else {
        await trx
          .insertInto('item_units')
          .values({
            id: newId(),
            company_id: actor.companyId,
            item_id: itemId,
            name: u.name,
            factor: u.factor,
            barcode,
            template_id: u.templateId ?? null,
            created_by: actor.userId,
          })
          .execute();
      }
    } catch (err) {
      if (isUnique(err)?.constraint === 'item_units_company_barcode_uq') throw barcodeTaken();
      if (isUnique(err)?.constraint === 'item_units_item_name_uq')
        throw new AppError('VALIDATION_ERROR', 400, 'Duplicate unit names');
      throw err;
    }
  }
};

// الإدخال داخل معاملة قائمة (تستعمله وحدات أخرى عبر index كي ينجح معه تغيير آخر أو يفشل معاً).
// Insert inside an existing transaction (other modules use it via index so another change succeeds or fails with it).
export const insertItemInTrx = async (
  trx: Trx,
  actor: Actor,
  input: CreateItemInput,
): Promise<string> => {
  await assertBarcodeFree(trx, input.barcode);
  const id = newId();
  try {
    await trx
      .insertInto('items')
      .values({
        id,
        company_id: actor.companyId,
        barcode: input.barcode,
        sku: input.sku ?? null,
        name: input.name,
        search_text: searchTextOf(input),
        price: input.price ?? null,
        supplier: input.supplier ?? null,
        category: input.category ?? null,
        account_no: input.accountNo ?? null,
        base_unit: input.baseUnit,
        tolerance_pct: input.tolerancePct ?? null,
        created_by: actor.userId,
        updated_by: actor.userId,
        deleted_at: null,
      })
      .execute();
  } catch (err) {
    return mapUnique(err);
  }
  await writeUnits(trx, actor, id, input.units);
  return id;
};

export const createItem = async (
  deps: ItemDeps,
  actor: Actor,
  input: CreateItemInput,
): Promise<ItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const id = await insertItemInTrx(trx, actor, input);
    return (await toViews(trx, await loadRows(trx, [id])))[0]!;
  });

export const getItem = (deps: ItemDeps, actor: Actor, id: string): Promise<ItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const view = (await toViews(trx, await loadRows(trx, [id])))[0];
    if (!view) throw notFound();
    return view;
  });

// بحث بالباركود الكامل (للمسح): لا يطابق جزءاً ولا يتجاهل الحالة. Exact barcode lookup (for scanning).
// باركود وحدة التعبئة يحلّ لصنفه مع الوحدة المطابقة. A pack-unit barcode resolves to its item with the matched unit.
export const getItemByBarcode = (
  deps: ItemDeps,
  actor: Actor,
  barcode: string,
): Promise<ItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const itemId = await itemIdByBarcode(trx, barcode);
    if (!itemId) throw notFound();
    const view = (await toViews(trx, await loadRows(trx, [itemId])))[0];
    if (!view) throw notFound();
    const matched = view.units.find((u) => u.barcode === barcode);
    return {
      ...view,
      matchedUnit: matched
        ? { id: matched.id, name: matched.name, factor: matched.factor, barcode }
        : null,
    };
  });

// الأصناف الحيّة المطابقة لفلتر القائمة (نفسه للعرض وللحذف الجماعي). Live items matching the list filter (shared by listing and bulk delete).
const filteredItems = (
  trx: Trx,
  f: {
    q?: string | undefined;
    category?: string | undefined;
    supplier?: string | undefined;
    active?: string | undefined;
    includeHidden?: string | undefined;
  },
) => {
  let q = trx.selectFrom('items').where('deleted_at', 'is', null);
  if (f.includeHidden !== 'true') q = q.where('import_hidden', '=', false);
  if (f.active) q = q.where('active', '=', f.active === 'true');
  if (f.category) q = q.where('category', '=', f.category);
  if (f.supplier) q = q.where('supplier', '=', f.supplier);
  // كل كلمة أو مقطع شرط مستقل (AND)، في نص البحث أو حرفياً في بديل/باركود وحدة.
  // Every word is an independent AND condition, in the search text or literally in an alias/unit barcode.
  for (const w of f.q ? searchTerms(f.q) : []) {
    const like = `%${escapeLike(w)}%`;
    q = q.where((eb) =>
      eb.or([
        sql<boolean>`search_text LIKE ${like} ESCAPE '\\'`,
        eb.exists(
          eb
            .selectFrom('item_barcodes')
            .select('id')
            .whereRef('item_barcodes.item_id', '=', 'items.id')
            .where('item_barcodes.deleted_at', 'is', null)
            .where(sql<boolean>`lower(item_barcodes.barcode) LIKE ${like} ESCAPE '\\'`),
        ),
        eb.exists(
          eb
            .selectFrom('item_units')
            .select('id')
            .whereRef('item_units.item_id', '=', 'items.id')
            .where(sql<boolean>`lower(item_units.barcode) LIKE ${like} ESCAPE '\\'`),
        ),
      ]),
    );
  }
  return q;
};

export const listItems = (
  deps: ItemDeps,
  actor: Actor,
  query: ItemListQuery,
): Promise<{ data: ItemView[]; meta: PageMeta }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const q = filteredItems(trx, query);

    const total = Number(
      (await q.select(sql<string>`count(*)`.as('n')).executeTakeFirstOrThrow()).n,
    );
    const col = { name: 'name', barcode: 'barcode', createdAt: 'created_at', price: 'price' }[
      query.sort
    ] as 'name' | 'barcode' | 'created_at' | 'price';
    const rows = await q
      .selectAll()
      // الفارغ (مثل صنف بلا سعر) يأتي أخيراً في الاتجاهين، لا أولاً في التنازلي كما يفعل PostgreSQL افتراضياً.
      // NULLs (e.g. no price) sort last both ways, not first when descending as PostgreSQL does by default.
      .orderBy(col, (ob) => (query.dir === 'asc' ? ob.asc().nullsLast() : ob.desc().nullsLast()))
      .orderBy('id')
      .limit(query.pageSize)
      .offset(offsetOf(query.page, query.pageSize))
      .execute();
    return { data: await toViews(trx, rows), meta: pageMeta(query.page, query.pageSize, total) };
  });

export const updateItem = async (
  deps: ItemDeps,
  actor: Actor,
  id: string,
  input: UpdateItemInput,
): Promise<ItemView> => {
  try {
    return await withTenant(deps.db, actor, async ({ trx }) => {
      const current = await trx
        .selectFrom('items')
        .selectAll()
        .where('id', '=', id)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (!current) throw notFound();
      if (input.barcode !== undefined && input.barcode !== current.barcode)
        await assertBarcodeFree(trx, input.barcode, { itemPrimaryId: id });
      const merged = {
        barcode: input.barcode ?? current.barcode,
        sku: input.sku === undefined ? current.sku : input.sku,
        name: input.name ?? current.name,
        category: input.category === undefined ? current.category : input.category,
        supplier: input.supplier === undefined ? current.supplier : input.supplier,
      };
      // الوحدة الأساسية الجديدة لا تتكرر مع وحدة قائمة. The new base unit must not repeat an existing unit name.
      if (input.baseUnit !== undefined && input.units === undefined) {
        const clash = await trx
          .selectFrom('item_units')
          .select('id')
          .where('item_id', '=', id)
          .where(sql<boolean>`lower(name) = ${input.baseUnit.toLowerCase()}`)
          .executeTakeFirst();
        if (clash)
          throw new AppError('VALIDATION_ERROR', 400, 'A unit cannot repeat the base unit name');
      }
      if (
        input.units &&
        input.units.some(
          (u) => u.name.toLowerCase() === (input.baseUnit ?? current.base_unit).toLowerCase(),
        )
      )
        throw new AppError('VALIDATION_ERROR', 400, 'A unit cannot repeat the base unit name');

      const updated = await trx
        .updateTable('items')
        .set((eb) => ({
          barcode: merged.barcode,
          sku: merged.sku,
          name: merged.name,
          category: merged.category,
          supplier: merged.supplier,
          search_text: searchTextOf(merged),
          ...(input.price !== undefined ? { price: input.price } : {}),
          ...(input.accountNo !== undefined ? { account_no: input.accountNo } : {}),
          ...(input.baseUnit !== undefined ? { base_unit: input.baseUnit } : {}),
          ...(input.tolerancePct !== undefined ? { tolerance_pct: input.tolerancePct } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
          ...(input.importHidden !== undefined ? { import_hidden: input.importHidden } : {}),
          version: eb('version', '+', 1),
          updated_at: new Date(),
          updated_by: actor.userId,
        }))
        .where('id', '=', id)
        .where('version', '=', input.version)
        .returning('id')
        .executeTakeFirst();
      if (!updated)
        throw new AppError('VERSION_CONFLICT', 409, 'The item was changed by someone else', {
          currentVersion: current.version,
        });
      if (input.units) await writeUnits(trx, actor, id, input.units);
      return (await toViews(trx, await loadRows(trx, [id])))[0]!;
    });
  } catch (err) {
    if (isUnique(err)) return mapUnique(err);
    throw err;
  }
};

// حذف ناعم للصنف وباركوداته البديلة معاً، وإلا بقيت البدائل تحجز الباركود فلا يُعاد استعماله.
// Soft-delete the item and its alternative barcodes together; otherwise the alternatives would keep the barcode reserved.
const softDeleteAliases = async (trx: Trx, actor: Actor, itemIds: string[]): Promise<void> => {
  await trx
    .updateTable('item_barcodes')
    .set({ deleted_at: new Date(), updated_at: new Date(), updated_by: actor.userId })
    .where('item_id', 'in', itemIds)
    .where('deleted_at', 'is', null)
    .execute();
  // باركودات الوحدات تُحرَّر مع حذف الصنف كي تُعاد استعمالها، كالبدائل.
  // Unit barcodes are freed with the item's deletion so they can be reused, like aliases.
  await trx
    .updateTable('item_units')
    .set({ barcode: null })
    .where('item_id', 'in', itemIds)
    .where('barcode', 'is not', null)
    .execute();
};

export const deleteItem = (deps: ItemDeps, actor: Actor, id: string): Promise<void> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const res = await trx
      .updateTable('items')
      .set({ deleted_at: new Date(), updated_at: new Date(), updated_by: actor.userId })
      .where('id', '=', id)
      .where('deleted_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!res) throw notFound();
    await softDeleteAliases(trx, actor, [id]);
  });

const BULK_CHUNK = 1000;

// حذف جماعي ناعم. بالمعرّفات: ما لا يوجد أو حُذف يُتجاوز ويُعدّ المحذوف فعلاً. بالفلتر: يجب أن يطابق العدد الحالي ما رآه المستخدم، وإلا 409.
// Bulk soft delete. By ids: unknown or already-deleted ids are skipped and the real count is returned. By filter: the current count must match what the user saw, else 409.
export const bulkDeleteItems = (
  deps: ItemDeps,
  actor: Actor,
  input: BulkDeleteItemsInput,
): Promise<{ deleted: number }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    let ids: string[];
    if ('ids' in input) {
      ids = (
        await trx
          .selectFrom('items')
          .select('id')
          .where('id', 'in', [...new Set(input.ids)])
          .where('deleted_at', 'is', null)
          .execute()
      ).map((r) => r.id);
    } else {
      ids = (await filteredItems(trx, input.filter).select('id').execute()).map((r) => r.id);
      if (ids.length !== input.expectedCount)
        throw new AppError('COUNT_CHANGED', 409, 'The number of matching items has changed', {
          actual: ids.length,
          expected: input.expectedCount,
        });
    }
    for (let i = 0; i < ids.length; i += BULK_CHUNK) {
      const part = ids.slice(i, i + BULK_CHUNK);
      await trx
        .updateTable('items')
        .set({ deleted_at: new Date(), updated_at: new Date(), updated_by: actor.userId })
        .where('id', 'in', part)
        .where('deleted_at', 'is', null)
        .execute();
      await softDeleteAliases(trx, actor, part);
    }
    await recordAudit(trx, actor, {
      action: 'item.bulk_delete',
      entityType: 'item',
      details: {
        deleted: ids.length,
        mode: 'ids' in input ? 'ids' : 'filter',
        ...('filter' in input ? { filter: input.filter } : {}),
      },
    });
    return { deleted: ids.length };
  });

// تصدير كتالوج الأصناف بأعمدة الاستيراد نفسها (ذهاباً وعودة)، شاملاً باركودات التعبئة.
// Export the item catalog in the import columns themselves (round trip), pack barcodes included.
export const exportItemsCsv = (deps: ItemDeps, actor: Actor): Promise<string> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const rows = await trx
      .selectFrom('items')
      .selectAll()
      .where('deleted_at', 'is', null)
      .orderBy('barcode')
      .execute();
    const views = await toViews(trx, rows);
    return itemsToCsv(
      views.map((v) => ({
        barcode: v.barcode,
        name: v.name,
        sku: v.sku,
        price: v.price,
        category: v.category,
        supplier: v.supplier,
        baseUnit: v.baseUnit,
        tolerancePct: v.tolerancePct,
        accountNo: v.accountNo,
        altBarcodes: v.barcodes.map((b) => b.barcode),
        packUnits: v.units.map((u) => ({ name: u.name, factor: u.factor, barcode: u.barcode })),
      })),
    );
  });

// ── قوالب الوحدات على مستوى الشركة ──────────────────────────────────────────
// Company-level unit templates: a reference list (carton ×12, box ×24…) applied to
// items; the item unit created from a template keeps its own editable factor.

export interface UnitTemplateView {
  id: string;
  name: string;
  defaultFactor: string;
  description: string | null;
  /** أصناف حيّة تستعمل القالب فعلاً. Live items actually using the template. */
  itemCount: number;
  version: number;
  createdAt: string;
}

const templateNotFound = (): AppError => new AppError('NOT_FOUND', 404, 'Unit template not found');

const templateViews = async (
  trx: Trx,
  rows: {
    id: string;
    name: string;
    default_factor: string;
    description: string | null;
    version: number;
    created_at: Date;
  }[],
): Promise<UnitTemplateView[]> => {
  if (rows.length === 0) return [];
  const usage = await trx
    .selectFrom('item_units as u')
    .innerJoin('items as i', 'i.id', 'u.item_id')
    .select(['u.template_id as template_id', sql<string>`count(distinct u.item_id)`.as('n')])
    .where(
      'u.template_id',
      'in',
      rows.map((r) => r.id),
    )
    .where('i.deleted_at', 'is', null)
    .groupBy('u.template_id')
    .execute();
  const counts = new Map(usage.map((u) => [u.template_id, Number(u.n)]));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    defaultFactor: dec(r.default_factor)!,
    description: r.description,
    itemCount: counts.get(r.id) ?? 0,
    version: r.version,
    createdAt: new Date(r.created_at).toISOString(),
  }));
};

const loadTemplate = async (trx: Trx, id: string) => {
  const row = await trx
    .selectFrom('unit_templates')
    .selectAll()
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw templateNotFound();
  return row;
};

export const listUnitTemplates = (deps: ItemDeps, actor: Actor): Promise<UnitTemplateView[]> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const rows = await trx
      .selectFrom('unit_templates')
      .selectAll()
      .where('deleted_at', 'is', null)
      .orderBy('default_factor')
      .orderBy('name')
      .execute();
    return templateViews(trx, rows);
  });

export const createUnitTemplate = (
  deps: ItemDeps,
  actor: Actor,
  input: CreateUnitTemplateInput,
): Promise<UnitTemplateView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const id = newId();
    try {
      await trx
        .insertInto('unit_templates')
        .values({
          id,
          company_id: actor.companyId,
          name: input.name,
          default_factor: input.defaultFactor,
          description: input.description?.trim() ? input.description.trim() : null,
          created_by: actor.userId,
          updated_by: actor.userId,
          deleted_at: null,
        })
        .execute();
    } catch (err) {
      if (isUnique(err)?.constraint === 'unit_templates_company_name_uq')
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          'A unit template with this name already exists',
        );
      throw err;
    }
    return (await templateViews(trx, [await loadTemplate(trx, id)]))[0]!;
  });

export const updateUnitTemplate = (
  deps: ItemDeps,
  actor: Actor,
  id: string,
  input: UpdateUnitTemplateInput,
): Promise<UnitTemplateView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const current = await loadTemplate(trx, id);
    try {
      const updated = await trx
        .updateTable('unit_templates')
        .set((eb) => ({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.defaultFactor !== undefined ? { default_factor: input.defaultFactor } : {}),
          ...(input.description !== undefined
            ? { description: input.description?.trim() ? input.description.trim() : null }
            : {}),
          version: eb('version', '+', 1),
          updated_at: new Date(),
          updated_by: actor.userId,
        }))
        .where('id', '=', id)
        .where('version', '=', input.version)
        .returning('id')
        .executeTakeFirst();
      if (!updated)
        throw new AppError(
          'VERSION_CONFLICT',
          409,
          'The unit template was changed by someone else',
          {
            currentVersion: current.version,
          },
        );
    } catch (err) {
      if (isUnique(err)?.constraint === 'unit_templates_company_name_uq')
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          'A unit template with this name already exists',
        );
      throw err;
    }
    return (await templateViews(trx, [await loadTemplate(trx, id)]))[0]!;
  });

// حذف ناعم للقالب فقط: وحدات الأصناف القائمة تبقى بمعاملاتها وباركوداتها وقراءاتها.
// Soft-delete the template only: existing item units keep their factors, barcodes and readings.
export const deleteUnitTemplate = (deps: ItemDeps, actor: Actor, id: string): Promise<void> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const done = await trx
      .updateTable('unit_templates')
      .set({ deleted_at: new Date(), updated_at: new Date(), updated_by: actor.userId })
      .where('id', '=', id)
      .where('deleted_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!done) throw templateNotFound();
  });

// تطبيق قالب على صنف: ينشئ وحدة تعبئة باسمه ومعامله (أو المعامل المُدخل) وباركود اختياري،
// أو يحدّث وحدة قائمة بنفس الاسم ويربطها بالقالب. مسح باركودها بعدها يختار الوحدة خادمياً.
// Apply a template to an item: create a pack unit with its name and factor (or the entered
// factor) and an optional barcode, or update a same-named existing unit and link it to the
// template. Scanning its barcode afterwards selects the unit server-side.
export const applyUnitTemplate = (
  deps: ItemDeps,
  actor: Actor,
  templateId: string,
  input: ApplyUnitTemplateInput,
): Promise<ItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const template = await loadTemplate(trx, templateId);
    const item = await trx
      .selectFrom('items')
      .select(['id', 'base_unit'])
      .where('id', '=', input.itemId)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!item) throw notFound();
    if (template.name.toLowerCase() === item.base_unit.toLowerCase())
      throw new AppError('VALIDATION_ERROR', 400, 'A unit cannot repeat the base unit name');
    const factor = input.factor ?? dec(template.default_factor)!;
    const existing = await trx
      .selectFrom('item_units')
      .selectAll()
      .where('item_id', '=', input.itemId)
      .where(sql<boolean>`lower(name) = ${template.name.toLowerCase()}`)
      .executeTakeFirst();
    if (existing) {
      if (input.barcode && input.barcode !== existing.barcode)
        await assertBarcodeFree(trx, input.barcode, { unitId: existing.id });
      if (!new Decimal(existing.factor).eq(new Decimal(factor)))
        await recordAudit(trx, actor, {
          action: 'item.unit_factor_change',
          entityType: 'item',
          entityId: input.itemId,
          details: {
            unitId: existing.id,
            unitName: template.name,
            from: dec(existing.factor),
            to: factor,
          },
        });
      await trx
        .updateTable('item_units')
        .set({
          factor,
          template_id: templateId,
          ...(input.barcode !== undefined ? { barcode: input.barcode } : {}),
        })
        .where('id', '=', existing.id)
        .execute();
    } else {
      const count = await trx
        .selectFrom('item_units')
        .select(sql<string>`count(*)`.as('n'))
        .where('item_id', '=', input.itemId)
        .executeTakeFirstOrThrow();
      if (Number(count.n) >= 10)
        throw new AppError('VALIDATION_ERROR', 400, 'An item can have at most 10 pack units');
      await addPackUnitInTrx(trx, actor, input.itemId, {
        name: template.name,
        factor,
        barcode: input.barcode ?? null,
        templateId,
      });
    }
    return (await toViews(trx, await loadRows(trx, [input.itemId])))[0]!;
  });
