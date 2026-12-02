import { escapeLike, normalizeSearch, offsetOf, pageMeta, searchTerms } from '@inventory/shared';
import type {
  BulkDeleteItemsInput,
  CreateItemInput,
  ItemListQuery,
  PageMeta,
  UpdateItemInput,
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
  version: number;
  units: { name: string; factor: string }[];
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
    .select(['item_id', 'name', 'factor'])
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
    version: r.version,
    units: units
      .filter((u) => u.item_id === r.id)
      .map((u) => ({ name: u.name, factor: dec(u.factor)! })),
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

// هل الباركود مستعمل: صنف حيّ أو باركود بديل حيّ (يُستثنى صنف بعينه عند تعديل باركوده).
// Is the barcode in use: a live item or a live alias (one item can be excluded when it edits its own barcode).
export const barcodeInUse = async (
  trx: Trx,
  barcode: string,
  exceptItemId?: string,
): Promise<boolean> => {
  let items = trx
    .selectFrom('items')
    .select('id')
    .where('barcode', '=', barcode)
    .where('deleted_at', 'is', null);
  if (exceptItemId) items = items.where('id', '!=', exceptItemId);
  if (await items.executeTakeFirst()) return true;
  return !!(await trx
    .selectFrom('item_barcodes')
    .select('id')
    .where('barcode', '=', barcode)
    .where('deleted_at', 'is', null)
    .executeTakeFirst());
};

// معرّف الصنف الحيّ صاحب الباركود (أصلياً أو بديلاً)، أو null. The live item owning the barcode (own or alias), or null.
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
  return alias?.item_id ?? null;
};

const barcodeTaken = (): AppError =>
  new AppError('BARCODE_TAKEN', 409, 'This barcode is already used by an item or an alias');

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
  if (await barcodeInUse(trx, barcode)) throw barcodeTaken();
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

const writeUnits = async (
  trx: Trx,
  actor: Actor,
  itemId: string,
  units: { name: string; factor: string }[],
): Promise<void> => {
  await trx.deleteFrom('item_units').where('item_id', '=', itemId).execute();
  if (units.length > 0) {
    await trx
      .insertInto('item_units')
      .values(
        units.map((u) => ({
          id: newId(),
          company_id: actor.companyId,
          item_id: itemId,
          name: u.name,
          factor: u.factor,
          created_by: actor.userId,
        })),
      )
      .execute();
  }
};

// الإدخال داخل معاملة قائمة (تستعمله وحدات أخرى عبر index كي ينجح معه تغيير آخر أو يفشل معاً).
// Insert inside an existing transaction (other modules use it via index so another change succeeds or fails with it).
export const insertItemInTrx = async (
  trx: Trx,
  actor: Actor,
  input: CreateItemInput,
): Promise<string> => {
  if (await barcodeInUse(trx, input.barcode)) throw barcodeTaken();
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
export const getItemByBarcode = (
  deps: ItemDeps,
  actor: Actor,
  barcode: string,
): Promise<ItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    // الباركود الأصلي أو بديل حيّ. The item's own barcode, or a live alias.
    const row = await trx
      .selectFrom('items')
      .selectAll()
      .where((eb) =>
        eb.or([
          eb('barcode', '=', barcode),
          eb(
            'id',
            'in',
            eb
              .selectFrom('item_barcodes')
              .select('item_id')
              .where('barcode', '=', barcode)
              .where('deleted_at', 'is', null),
          ),
        ]),
      )
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!row) throw notFound();
    return (await toViews(trx, [row]))[0]!;
  });

// الأصناف الحيّة المطابقة لفلتر القائمة (نفسه للعرض وللحذف الجماعي). Live items matching the list filter (shared by listing and bulk delete).
const filteredItems = (
  trx: Trx,
  f: {
    q?: string | undefined;
    category?: string | undefined;
    supplier?: string | undefined;
    active?: string | undefined;
  },
) => {
  let q = trx.selectFrom('items').where('deleted_at', 'is', null);
  if (f.active) q = q.where('active', '=', f.active === 'true');
  if (f.category) q = q.where('category', '=', f.category);
  if (f.supplier) q = q.where('supplier', '=', f.supplier);
  // كل كلمة أو مقطع شرط مستقل (AND). Every word or fragment is an independent AND condition.
  for (const w of f.q ? searchTerms(f.q) : [])
    q = q.where(sql<boolean>`search_text LIKE ${`%${escapeLike(w)}%`} ESCAPE '\\'`);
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
        if (await barcodeInUse(trx, input.barcode, id)) throw barcodeTaken();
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
const softDeleteAliases = (trx: Trx, actor: Actor, itemIds: string[]) =>
  trx
    .updateTable('item_barcodes')
    .set({ deleted_at: new Date(), updated_at: new Date(), updated_by: actor.userId })
    .where('item_id', 'in', itemIds)
    .where('deleted_at', 'is', null)
    .execute();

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
