import { offsetOf, pageMeta } from '@inventory/shared';
import type {
  ApprovePendingItemInput,
  CreatePendingItemInput,
  LinkPendingItemInput,
  PageMeta,
  PendingItemListQuery,
  RejectPendingItemInput,
} from '@inventory/shared';
import Decimal from 'decimal.js';
import type { Kysely, Transaction } from 'kysely';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';
import { addAliasInTrx, insertItemInTrx, itemIdByBarcode } from '../items';

export interface PendingDeps {
  db: Kysely<Database>;
}
export interface Actor {
  companyId: string;
  userId: string;
}
export interface PendingItemView {
  id: string;
  barcode: string;
  name: string;
  price: string | null;
  note: string | null;
  productPhotoId: string | null;
  barcodePhotoId: string | null;
  status: string;
  itemId: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  version: number;
  createdAt: string;
  createdByName: string;
}

type Trx = Transaction<Database>;
const notFound = (): AppError => new AppError('NOT_FOUND', 404, 'Pending item not found');

const baseQuery = (trx: Trx) =>
  trx
    .selectFrom('pending_items as p')
    .innerJoin('users as u', 'u.id', 'p.created_by')
    .where('p.deleted_at', 'is', null)
    .select([
      'p.id',
      'p.barcode',
      'p.name',
      'p.price',
      'p.note',
      'p.product_photo_id',
      'p.barcode_photo_id',
      'p.status',
      'p.item_id',
      'p.review_note',
      'p.reviewed_at',
      'p.version',
      'p.created_at',
      'u.display_name as created_by_name',
    ]);
type Row = Awaited<ReturnType<ReturnType<typeof baseQuery>['execute']>>[number];

const toView = (r: Row): PendingItemView => ({
  id: r.id,
  barcode: r.barcode,
  name: r.name,
  price: r.price === null ? null : new Decimal(r.price).toFixed(),
  note: r.note,
  productPhotoId: r.product_photo_id,
  barcodePhotoId: r.barcode_photo_id,
  status: r.status,
  itemId: r.item_id,
  reviewNote: r.review_note,
  reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
  version: r.version,
  createdAt: r.created_at.toISOString(),
  createdByName: r.created_by_name,
});

const loadView = async (trx: Trx, id: string): Promise<PendingItemView> => {
  const row = await baseQuery(trx).where('p.id', '=', id).executeTakeFirst();
  if (!row) throw notFound();
  return toView(row);
};

// الصورة يجب أن تكون ملفاً رفعته الشركة نفسها وبغرضها الصحيح (RLS تُخفي ملفات الشركات الأخرى).
// A photo must be a file of this company with the right purpose (RLS hides other companies' files).
const checkPhoto = async (
  trx: Trx,
  id: string | undefined,
  purpose: 'product_photo' | 'barcode_photo',
): Promise<void> => {
  if (!id) return;
  const f = await trx.selectFrom('files').select('purpose').where('id', '=', id).executeTakeFirst();
  if (!f || f.purpose !== purpose)
    throw new AppError('INVALID_PHOTO', 422, `Photo must be an uploaded ${purpose} file`);
};

export const createPendingItem = (
  deps: PendingDeps,
  actor: Actor,
  input: CreatePendingItemInput,
): Promise<PendingItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const owner = await itemIdByBarcode(trx, input.barcode);
    if (owner)
      throw new AppError('ITEM_EXISTS', 409, 'An item with this barcode already exists', {
        itemId: owner,
      });
    const existing = await trx
      .selectFrom('pending_items')
      .select('id')
      .where('barcode', '=', input.barcode)
      .where('status', '=', 'pending')
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (existing)
      throw new AppError(
        'PENDING_EXISTS',
        409,
        'This barcode is already registered and awaiting review',
        {
          pendingId: existing.id,
        },
      );
    await checkPhoto(trx, input.productPhotoId, 'product_photo');
    await checkPhoto(trx, input.barcodePhotoId, 'barcode_photo');
    const id = newId();
    await trx
      .insertInto('pending_items')
      .values({
        id,
        company_id: actor.companyId,
        barcode: input.barcode,
        name: input.name,
        price: input.price ?? null,
        note: input.note ?? null,
        product_photo_id: input.productPhotoId ?? null,
        barcode_photo_id: input.barcodePhotoId ?? null,
        created_by: actor.userId,
        updated_by: actor.userId,
        deleted_at: null,
      })
      .execute();
    return loadView(trx, id);
  });

export const listPendingItems = (
  deps: PendingDeps,
  actor: Actor,
  query: PendingItemListQuery,
): Promise<{ data: PendingItemView[]; meta: PageMeta }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    let q = baseQuery(trx);
    if (query.status) q = q.where('p.status', '=', query.status);
    const total = Number(
      (
        await trx
          .selectFrom('pending_items')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('deleted_at', 'is', null)
          .$if(query.status !== undefined, (qb) => qb.where('status', '=', query.status as string))
          .executeTakeFirstOrThrow()
      ).n,
    );
    // المعلّق أولاً ثم الأقدم، فما ينتظر قراراً يظهر في الأعلى. Pending first, oldest first: what awaits a decision is on top.
    const rows = await q
      .orderBy((eb) => eb.case().when('p.status', '=', 'pending').then(0).else(1).end())
      .orderBy('p.created_at', 'asc')
      .orderBy('p.id')
      .limit(query.pageSize)
      .offset(offsetOf(query.page, query.pageSize))
      .execute();
    return { data: rows.map(toView), meta: pageMeta(query.page, query.pageSize, total) };
  });

export const getPendingItem = (
  deps: PendingDeps,
  actor: Actor,
  id: string,
): Promise<PendingItemView> => withTenant(deps.db, actor, ({ trx }) => loadView(trx, id));

// يقفل الصف ويتحقق من الحالة والنسخة قبل أي قرار. Lock the row and check status and version before any decision.
const lockPending = async (trx: Trx, id: string, version: number) => {
  const row = await trx
    .selectFrom('pending_items')
    .selectAll()
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw notFound();
  if (row.status !== 'pending')
    throw new AppError('ALREADY_REVIEWED', 409, 'This registration was already reviewed');
  if (row.version !== version)
    throw new AppError('VERSION_CONFLICT', 409, 'The registration was changed by someone else', {
      currentVersion: row.version,
    });
  return row;
};

// الاعتماد: ينشئ الصنف والقرار في معاملة واحدة، فلا يبقى صنف دون قرار ولا قرار دون صنف.
// Approval: the item and the decision in one transaction, so neither exists without the other.
export const approvePendingItem = (
  deps: PendingDeps,
  actor: Actor,
  id: string,
  input: ApprovePendingItemInput,
): Promise<{ pending: PendingItemView; itemId: string }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const row = await lockPending(trx, id, input.version);
    const price = input.price === undefined ? row.price : input.price;
    const itemId = await insertItemInTrx(trx, actor, {
      barcode: row.barcode,
      name: input.name ?? row.name,
      ...(price !== null && price !== undefined ? { price: new Decimal(price).toFixed() } : {}),
      ...(input.category ? { category: input.category } : {}),
      ...(input.supplier ? { supplier: input.supplier } : {}),
      baseUnit: 'قطعة',
      units: [],
    });
    await trx
      .updateTable('pending_items')
      .set((eb) => ({
        status: 'approved',
        item_id: itemId,
        reviewed_by: actor.userId,
        reviewed_at: new Date(),
        version: eb('version', '+', 1),
        updated_at: new Date(),
        updated_by: actor.userId,
      }))
      .where('id', '=', id)
      .execute();
    await recordAudit(trx, actor, {
      action: 'pending_item.approve',
      entityType: 'pending_item',
      entityId: id,
      details: { barcode: row.barcode, itemId },
    });
    return { pending: await loadView(trx, id), itemId };
  });

// الربط بصنف قائم: يصير الباركود بديلاً له، فتُحتسب عدّاته عليه (النتائج الحية تحلّ الباركود)، ويُغلق الطلب معتمداً.
// Link to an existing item: the barcode becomes its alias, so earlier counts apply to it (live results resolve the barcode),
// and the request closes as approved.
export const linkPendingItem = (
  deps: PendingDeps,
  actor: Actor,
  id: string,
  input: LinkPendingItemInput,
): Promise<PendingItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const row = await lockPending(trx, id, input.version);
    await addAliasInTrx(trx, actor, input.itemId, row.barcode);
    await trx
      .updateTable('pending_items')
      .set((eb) => ({
        status: 'approved',
        item_id: input.itemId,
        reviewed_by: actor.userId,
        reviewed_at: new Date(),
        version: eb('version', '+', 1),
        updated_at: new Date(),
        updated_by: actor.userId,
      }))
      .where('id', '=', id)
      .execute();
    await recordAudit(trx, actor, {
      action: 'pending_item.link',
      entityType: 'pending_item',
      entityId: id,
      details: { barcode: row.barcode, itemId: input.itemId },
    });
    return loadView(trx, id);
  });

export const rejectPendingItem = (
  deps: PendingDeps,
  actor: Actor,
  id: string,
  input: RejectPendingItemInput,
): Promise<PendingItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const row = await lockPending(trx, id, input.version);
    await trx
      .updateTable('pending_items')
      .set((eb) => ({
        status: 'rejected',
        review_note: input.reason,
        reviewed_by: actor.userId,
        reviewed_at: new Date(),
        version: eb('version', '+', 1),
        updated_at: new Date(),
        updated_by: actor.userId,
      }))
      .where('id', '=', id)
      .execute();
    await recordAudit(trx, actor, {
      action: 'pending_item.reject',
      entityType: 'pending_item',
      entityId: id,
      details: { barcode: row.barcode, reason: input.reason },
    });
    return loadView(trx, id);
  });
