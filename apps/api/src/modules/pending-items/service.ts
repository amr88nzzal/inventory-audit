import { offsetOf, pageMeta, toBaseQuantity } from '@inventory/shared';
import type {
  ApprovePendingItemInput,
  CreatePendingItemInput,
  LinkPendingItemInput,
  PageMeta,
  PendingItemListQuery,
  RejectPendingItemInput,
} from '@inventory/shared';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { Kysely, Transaction } from 'kysely';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';
import { addAliasInTrx, addPackUnitInTrx, insertItemInTrx, itemIdByBarcode } from '../items';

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
  /** سياق العدّ: كمية ووحدة ومهمة وموقع ومورد وفئة وحساب (المرحلة 5).
   * Count context: quantity, unit, task, location, supplier, category, account (phase 5). */
  quantity: string | null;
  unitName: string | null;
  taskId: string | null;
  taskNo: number | null;
  taskTitle: string | null;
  locationId: string | null;
  locationCode: string | null;
  locationName: string | null;
  supplier: string | null;
  category: string | null;
  accountNo: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  version: number;
  createdAt: string;
  createdByName: string;
}

type Trx = Transaction<Database>;
const notFound = (): AppError => new AppError('NOT_FOUND', 404, 'Pending item not found');
const dec = (v: string | null): string | null => (v === null ? null : new Decimal(v).toFixed());

const baseQuery = (trx: Trx) =>
  trx
    .selectFrom('pending_items as p')
    .innerJoin('users as u', 'u.id', 'p.created_by')
    .leftJoin('audit_tasks as t', 't.id', 'p.task_id')
    .leftJoin('locations as l', 'l.id', 'p.location_id')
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
      'p.quantity',
      'p.unit_name',
      'p.task_id',
      't.task_no as task_no',
      't.title as task_title',
      'p.location_id',
      'l.code as location_code',
      'l.name as location_name',
      'p.supplier',
      'p.category',
      'p.account_no',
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
  price: dec(r.price),
  note: r.note,
  productPhotoId: r.product_photo_id,
  barcodePhotoId: r.barcode_photo_id,
  status: r.status,
  itemId: r.item_id,
  quantity: dec(r.quantity),
  unitName: r.unit_name,
  taskId: r.task_id,
  taskNo: r.task_no,
  taskTitle: r.task_title,
  locationId: r.location_id,
  locationCode: r.location_code,
  locationName: r.location_name,
  supplier: r.supplier,
  category: r.category,
  accountNo: r.account_no,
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

// سياق المهمة/الموقع في التسجيل اليدوي: المهمة موجودة والعدّاد مسند إليها أو يملك
// read_all (غير المرئية 404 كمسارات المهام)، والموقع من مستودع المهمة إن ذُكرا معاً،
// وموجود نشط إن ذُكر وحده.
// Task/location context on manual registration: the task exists and the counter is
// assigned to it or holds read_all (invisible = 404, like the task paths), the location
// belongs to the task's warehouse when both are given, and exists active when alone.
const checkContext = async (
  trx: Trx,
  actor: Actor,
  input: CreatePendingItemInput,
  seeAll: boolean,
): Promise<void> => {
  let warehouseId: string | null = null;
  if (input.taskId) {
    const task = await trx
      .selectFrom('audit_tasks')
      .select(['id', 'warehouse_id'])
      .where('id', '=', input.taskId)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!task) throw new AppError('NOT_FOUND', 404, 'Task not found');
    if (!seeAll) {
      const assigned = await trx
        .selectFrom('audit_task_assignees')
        .select('task_id')
        .where('task_id', '=', input.taskId)
        .where('user_id', '=', actor.userId)
        .executeTakeFirst();
      if (!assigned) throw new AppError('NOT_FOUND', 404, 'Task not found');
    }
    warehouseId = task.warehouse_id;
  }
  if (input.locationId) {
    let q = trx
      .selectFrom('locations')
      .select('id')
      .where('id', '=', input.locationId)
      .where('active', '=', true)
      .where('deleted_at', 'is', null);
    if (warehouseId) q = q.where('warehouse_id', '=', warehouseId);
    if (!(await q.executeTakeFirst()))
      throw new AppError(
        'INVALID_LOCATION',
        422,
        'The location is unknown, inactive, or outside the task warehouse',
      );
  }
};

export const createPendingItem = (
  deps: PendingDeps,
  actor: Actor,
  input: CreatePendingItemInput,
  seeAll = false,
): Promise<PendingItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const owner = await itemIdByBarcode(trx, input.barcode);
    if (owner)
      throw new AppError('ITEM_EXISTS', 409, 'An item with this barcode already exists', {
        itemId: owner,
      });
    await checkContext(trx, actor, input, seeAll);
    await checkPhoto(trx, input.productPhotoId, 'product_photo');
    await checkPhoto(trx, input.barcodePhotoId, 'barcode_photo');
    const existing = await trx
      .selectFrom('pending_items')
      .selectAll()
      .where('barcode', '=', input.barcode)
      .where('status', '=', 'pending')
      .where('deleted_at', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (existing) {
      // معلّق التقطه المسح تلقائياً (اسمه الباركود مؤقتاً) يُثرى بالتسجيل اليدوي بدل
      // رفضه: الاسم والصور والسياق تصل المراجع، ولا معلّق ثانٍ لنفس الباركود.
      // A pending auto-captured by a scan (its name is the barcode for now) is enriched
      // by the manual registration instead of refused: name, photos and context reach
      // the reviewer, and no second pending appears for the barcode.
      if (existing.name !== existing.barcode)
        throw new AppError(
          'PENDING_EXISTS',
          409,
          'This barcode is already registered and awaiting review',
          { pendingId: existing.id },
        );
      await trx
        .updateTable('pending_items')
        .set((eb) => ({
          name: input.name,
          price: input.price ?? existing.price,
          note: input.note ?? existing.note,
          product_photo_id: input.productPhotoId ?? existing.product_photo_id,
          barcode_photo_id: input.barcodePhotoId ?? existing.barcode_photo_id,
          quantity: input.quantity ?? existing.quantity,
          unit_name: input.unitName ?? existing.unit_name,
          task_id: input.taskId ?? existing.task_id,
          location_id: input.locationId ?? existing.location_id,
          supplier: input.supplier ?? existing.supplier,
          category: input.category ?? existing.category,
          account_no: input.accountNo ?? existing.account_no,
          version: eb('version', '+', 1),
          updated_at: new Date(),
          updated_by: actor.userId,
        }))
        .where('id', '=', existing.id)
        .execute();
      return loadView(trx, existing.id);
    }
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
        quantity: input.quantity ?? null,
        unit_name: input.unitName ?? null,
        task_id: input.taskId ?? null,
        location_id: input.locationId ?? null,
        supplier: input.supplier ?? null,
        category: input.category ?? null,
        account_no: input.accountNo ?? null,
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
type PendingRow = Awaited<ReturnType<typeof lockPending>>;

// حقن العدّ عند الاعتماد/الربط: إن وُجدت مهمة وكمية ولم توجد سجلات مجهولة سارية
// بنفس الباركود في تلك المهمة، يُحقن سجل count واحد موثق المصدر (الملاحظة تذكر
// Pending، والمستخدم منشئ المعلّق، والموقع موقعه، ووقت المسح وقت إنشائه؛ ومع
// وحدة تعبئة الكمية بكمية الوحدة والأساسي = الكمية × المعامل). إن وُجدت سجلات
// مجهولة فهي تُحتسب أصلاً بحلّ الباركود فلا حقن ولا مضاعفة. مهمة مغلقة/ملغاة:
// يُتخطى الحقن ويُوثَّق في التدقيق.
// Count injection on approve/link: with a task and a quantity and no live unknown
// records of the same barcode in that task, one source-documented count record is
// injected (the note mentions Pending, the user is the pending's creator, the location
// is its location, scanned_at is its creation time; with a pack unit the quantity is
// in unit terms and base = quantity × factor). Existing unknown records already count
// through barcode resolution, so no injection and no doubling. A closed/cancelled task
// skips the injection, documented in the audit log.
const injectPendingCount = async (
  trx: Trx,
  actor: Actor,
  row: PendingRow,
  itemId: string,
  unit?: { id: string; factor: string },
): Promise<{ injected: boolean; skipped?: string }> => {
  if (!row.task_id || !row.quantity) return { injected: false, skipped: 'no_task_or_quantity' };
  const taskId = row.task_id;
  const quantity = row.quantity;
  const task = await trx
    .selectFrom('audit_tasks')
    .select('status')
    .where('id', '=', taskId)
    .executeTakeFirst();
  if (!task || task.status === 'closed' || task.status === 'cancelled')
    return { injected: false, skipped: 'task_closed_or_cancelled' };
  const unknown = await trx
    .selectFrom('audit_records as r')
    .select(sql<string>`count(*)`.as('n'))
    .where('r.task_id', '=', taskId)
    .where('r.barcode', '=', row.barcode)
    .where('r.kind', '=', 'count')
    .where('r.item_id', 'is', null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb.selectFrom('audit_records as v').select('v.id').whereRef('v.voids_id', '=', 'r.id'),
        ),
      ),
    )
    .executeTakeFirstOrThrow();
  if (Number(unknown.n) > 0) return { injected: false, skipped: 'unknown_records_exist' };
  // جولة إعادة العدّ السارية للصنف إن وُجدت، وإلا الأولى، كي يُحتسب الحقن فعلاً.
  // The item's live recount round when one exists, else round 1, so the injection really counts.
  const rc = await trx
    .selectFrom('audit_recounts')
    .select(sql<number>`max(round)`.as('round'))
    .where('task_id', '=', taskId)
    .where('item_id', '=', itemId)
    .executeTakeFirst();
  await trx
    .insertInto('audit_records')
    .values({
      id: newId(),
      company_id: actor.companyId,
      task_id: taskId,
      user_id: row.created_by,
      kind: 'count',
      location_id: row.location_id,
      item_id: itemId,
      barcode: row.barcode,
      quantity: new Decimal(quantity).toFixed(),
      unit_id: unit?.id ?? null,
      base_quantity: unit ? toBaseQuantity(quantity, unit.factor) : new Decimal(quantity).toFixed(),
      voids_id: null,
      photo_file_id: null,
      round: rc?.round ? Number(rc.round) : 1,
      note: 'أُحقن من مراجعة Pending — injected from Pending review',
      scanned_at: row.created_at,
    })
    .execute();
  return { injected: true };
};

const decide = async (trx: Trx, actor: Actor, id: string, itemId: string): Promise<void> => {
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
};

// الاعتماد: ينشئ الصنف والقرار في معاملة واحدة، فلا يبقى صنف دون قرار ولا قرار دون صنف.
// المورد والفئة والحساب والوحدة الأساسية من سياق المعلّق افتراضياً، ومدخل المراجع يسبق.
// Approval: the item and the decision in one transaction, so neither exists without the other.
// Supplier, category, account and base unit default from the pending context; reviewer input wins.
export const approvePendingItem = (
  deps: PendingDeps,
  actor: Actor,
  id: string,
  input: ApprovePendingItemInput,
): Promise<{ pending: PendingItemView; itemId: string }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const row = await lockPending(trx, id, input.version);
    const price = input.price === undefined ? row.price : input.price;
    const category = input.category ?? row.category;
    const supplier = input.supplier ?? row.supplier;
    const accountNo = input.accountNo ?? row.account_no;
    const itemId = await insertItemInTrx(trx, actor, {
      barcode: row.barcode,
      name: input.name ?? row.name,
      ...(price !== null && price !== undefined ? { price: new Decimal(price).toFixed() } : {}),
      ...(category ? { category } : {}),
      ...(supplier ? { supplier } : {}),
      ...(accountNo ? { accountNo } : {}),
      baseUnit: input.baseUnit ?? row.unit_name ?? 'قطعة',
      units: [],
    });
    const injection = await injectPendingCount(trx, actor, row, itemId);
    await decide(trx, actor, id, itemId);
    await recordAudit(trx, actor, {
      action: 'pending_item.approve',
      entityType: 'pending_item',
      entityId: id,
      details: {
        barcode: row.barcode,
        itemId,
        countInjected: injection.injected,
        ...(injection.skipped ? { countInjectionSkipped: injection.skipped } : {}),
      },
    });
    return { pending: await loadView(trx, id), itemId };
  });

// الربط بصنف قائم: يصير الباركود بديلاً له — أو باركود وحدة تعبئة بمعاملها مع
// asPackUnit — فتُحتسب عدّاته عليه (النتائج الحية تحلّ الباركود)، ويُغلق الطلب معتمداً.
// Link to an existing item: the barcode becomes its alias — or a pack-unit barcode with
// its factor under asPackUnit — so earlier counts apply to it (live results resolve the
// barcode), and the request closes as approved.
export const linkPendingItem = (
  deps: PendingDeps,
  actor: Actor,
  id: string,
  input: LinkPendingItemInput,
): Promise<PendingItemView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const row = await lockPending(trx, id, input.version);
    let unit: { id: string; factor: string } | undefined;
    if (input.asPackUnit) {
      const created = await addPackUnitInTrx(trx, actor, input.itemId, {
        name: input.asPackUnit.name,
        factor: input.asPackUnit.factor,
        barcode: row.barcode,
      });
      unit = { id: created.id, factor: input.asPackUnit.factor };
    } else {
      await addAliasInTrx(trx, actor, input.itemId, row.barcode);
    }
    const injection = await injectPendingCount(trx, actor, row, input.itemId, unit);
    await decide(trx, actor, id, input.itemId);
    await recordAudit(trx, actor, {
      action: 'pending_item.link',
      entityType: 'pending_item',
      entityId: id,
      details: {
        barcode: row.barcode,
        itemId: input.itemId,
        ...(unit ? { packUnitId: unit.id, packFactor: unit.factor } : {}),
        countInjected: injection.injected,
        ...(injection.skipped ? { countInjectionSkipped: injection.skipped } : {}),
      },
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
