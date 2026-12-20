import {
  barcodeCandidates,
  inScope,
  locationInScope,
  offsetOf,
  pageMeta,
  toBaseQuantity,
} from '@inventory/shared';
import type { PageMeta, ScanBatch, ScanEvent, ScanListQuery } from '@inventory/shared';
import { newId, withTenant } from '../../db';
import { AppError } from '../../errors';
import Decimal from 'decimal.js';
import { resolvedPackUnits } from './results';
import { loadVisible } from './service';
import { loadTaskScope } from './task-scope';
import type { LoadedTaskScope } from './task-scope';
import type { Actor, TaskDeps, Trx } from './service';

export type ScanStatus = 'created' | 'duplicate' | 'rejected';
export interface ScanResult {
  id: string;
  status: ScanStatus;
  code?: string;
  message?: string;
  // يُعاد للعدّ المقبول: هل الباركود مجهول (يحتاج مراجعة). For an accepted count: is the barcode unknown (needs review).
  unknownItem?: boolean;
}

export interface ScanView {
  id: string;
  kind: 'count' | 'void' | 'damaged';
  userId: string;
  userName: string;
  barcode: string | null;
  itemId: string | null;
  itemName: string | null;
  quantity: string | null;
  unitName: string | null;
  baseQuantity: string | null;
  locationCode: string | null;
  voidsId: string | null;
  voided: boolean;
  // معرّف صورة التلف لسجل damaged. The damage photo id of a damaged record.
  photoFileId: string | null;
  note: string | null;
  scannedAt: string;
  receivedAt: string;
}

const reject = (id: string, code: string, message: string): ScanResult => ({
  id,
  status: 'rejected',
  code,
  message,
});

// مقارنة الحمولة لتمييز إعادة الإرسال الحقيقية من إعادة استعمال المعرّف لحدث مختلف.
// Payload comparison tells a genuine replay apart from the same id reused for a different event.
const sameInstant = (a: Date, b: string): boolean => a.getTime() === new Date(b).getTime();

// التقاط المجهول: مسح عدّ لباركود لا صنف له يُنشئ معلّقاً بسياقه (المهمة والموقع
// والكمية الأساسية والعدّاد) إن لم يوجد معلّق بنفس الباركود؛ وإن وُجد بلا سياق
// مهمة تُملأ الحقول الناقصة فقط. باركود وحدة تعبئة معروف لا يصل هنا أصلاً لأنه
// معروف. الالتقاط لا يكسر المسح: تعارض التزامن على قيد المعلّق الواحد يُبتلع.
// Capturing the unknown: a count scan of a barcode with no item creates a pending
// registration with its context (task, location, base quantity, counter) when none
// exists for that barcode; an existing one without task context gets only its missing
// fields filled. A known pack-unit barcode never reaches here, being known. Capture
// never breaks the scan: a concurrency clash on the one-pending constraint is swallowed.
const captureUnknown = async (
  trx: Trx,
  actor: Actor,
  taskId: string,
  barcode: string,
  baseQuantity: string,
  locationId: string | null,
): Promise<void> => {
  const existing = await trx
    .selectFrom('pending_items')
    .select(['id', 'task_id', 'location_id', 'quantity'])
    .where('barcode', '=', barcode)
    .where('status', '=', 'pending')
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!existing) {
    await trx
      .insertInto('pending_items')
      .values({
        id: newId(),
        company_id: actor.companyId,
        barcode,
        // الاسم مؤقتاً هو الباركود حتى يسمّيه العدّاد أو المراجع. The name is the barcode for now, until counter or reviewer names it.
        name: barcode,
        quantity: baseQuantity,
        task_id: taskId,
        location_id: locationId,
        created_by: actor.userId,
        updated_by: actor.userId,
        deleted_at: null,
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
    return;
  }
  // معلّق له سياق مهمة أصلاً لا يُمسّ: سياقه الأول هو المرجع. A pending that already
  // has task context is untouched: its first context is the reference.
  if (existing.task_id !== null) return;
  const fill: { task_id?: string; location_id?: string; quantity?: string } = { task_id: taskId };
  if (existing.location_id === null && locationId !== null) fill.location_id = locationId;
  if (existing.quantity === null) fill.quantity = baseQuantity;
  if (Object.keys(fill).length > 0)
    await trx
      .updateTable('pending_items')
      .set((eb) => ({
        ...fill,
        version: eb('version', '+', 1),
        updated_at: new Date(),
        updated_by: actor.userId,
      }))
      .where('id', '=', existing.id)
      .where('status', '=', 'pending')
      .execute();
};

// يعالج حدثاً واحداً داخل معاملة الدفعة. لا يرمي للرفض المنطقي كي لا تفشل بقية الدفعة.
// Handles one event inside the batch transaction. Logical rejections are returned, not thrown, so the rest of the batch survives.
const handleEvent = async (
  trx: Trx,
  actor: Actor,
  task: {
    id: string;
    warehouse_id: string;
  },
  scope: LoadedTaskScope,
  e: ScanEvent,
): Promise<ScanResult> => {
  let itemId: string | null = null;
  let quantity: string | null = null;
  let unitId: string | null = null;
  let baseQuantity: string | null = null;
  let locationId: string | null = null;
  let barcode: string | null = null;
  let voidsId: string | null = null;
  let photoFileId: string | null = null;
  let unknownItem = false;
  let round = 1;

  if (e.kind === 'void') {
    const target = await trx
      .selectFrom('audit_records')
      .select(['id', 'kind', 'user_id'])
      .where('id', '=', e.voidsId)
      .where('task_id', '=', task.id)
      .executeTakeFirst();
    // يُلغى العدّ الخاص بالمستخدم نفسه فقط؛ غيره كأنه غير موجود. Only your own counts can be voided; others look absent.
    if (!target || target.user_id !== actor.userId)
      return reject(e.id, 'VOID_TARGET_NOT_FOUND', 'Record to void not found');
    if (target.kind === 'void')
      return reject(e.id, 'VOID_TARGET_INVALID', 'Only a count or a damaged record can be voided');
    const already = await trx
      .selectFrom('audit_records')
      .select('id')
      .where('voids_id', '=', e.voidsId)
      .executeTakeFirst();
    if (already && already.id !== e.id)
      return reject(e.id, 'ALREADY_VOIDED', 'This record is already voided');
    voidsId = e.voidsId;
  } else {
    barcode = e.barcode;
    const candidates = barcodeCandidates(e.barcode);
    const item = await trx
      .selectFrom('items')
      .select(['id', 'category', 'supplier'])
      // الباركود الأصلي أو بديل حيّ أو باركود وحدة تعبئة. The item's own barcode, a live alias, or a pack-unit barcode.
      .where((eb) =>
        eb.or([
          eb('barcode', 'in', candidates),
          eb(
            'id',
            'in',
            eb
              .selectFrom('item_barcodes')
              .select('item_id')
              .where('barcode', 'in', candidates)
              .where('deleted_at', 'is', null),
          ),
          eb(
            'id',
            'in',
            eb.selectFrom('item_units').select('item_id').where('barcode', 'in', candidates),
          ),
        ]),
      )
      .where('deleted_at', 'is', null)
      .where('active', '=', true)
      .executeTakeFirst();
    itemId = item?.id ?? null;
    unknownItem = itemId === null;
    // صنف خارج نطاق المهمة (فئة/مورّد/قائمة أصناف): يُرفض، والتالف مثله. الباركود المجهول لا نطاق له فيبقى لمسار المواد غير المعرّفة.
    // An item outside the task scope (category/supplier/item list) is rejected, damaged records included. An unknown barcode has no scope, so it keeps the unknown-item path.
    if (item && !inScope(scope, { id: item.id, category: item.category, supplier: item.supplier }))
      return reject(e.id, 'ITEM_OUT_OF_SCOPE', 'This item is outside the task scope');
    // حصر المواقع: مسح بلا موقع أو بموقع خارج القائمة يُرفض صراحة (عدّاً وتالفاً،
    // وقبل فحص صورة التالف كحصر الأصناف)، فخارج النطاق لا يُحتسب صامتاً أبداً.
    // Location restriction: a scan with no location or one outside the list is refused
    // explicitly (count and damaged alike, before the damage-photo check like the item
    // scope), so out-of-scope work is never silently counted.
    if (!locationInScope(scope.locationIds, e.locationId))
      return reject(e.id, 'LOCATION_OUT_OF_SCOPE', 'This location is outside the task scope');
    // صنف عليه إعادة عدّ: لا يعدّه إلا المراجع المسند، وتُسجَّل في جولته. التالف خارج الجولات فلا يخضع لهذا.
    // An item under recount: only the assigned reviewer counts it, in its round. A damaged record is outside the rounds, so it is exempt.
    if (itemId && e.kind === 'count') {
      const rc = await trx
        .selectFrom('audit_recounts')
        .select(['round', 'assignee_id'])
        .where('task_id', '=', task.id)
        .where('item_id', '=', itemId)
        .orderBy('round', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (rc) {
        // إعادة إرسال حدث محفوظ سابقاً ليست مخالفة، فتمرّ لمسار التكرار. Replaying an already stored event is not a violation; it falls through to the duplicate path.
        const stored = await trx
          .selectFrom('audit_records')
          .select('id')
          .where('id', '=', e.id)
          .executeTakeFirst();
        if (!stored) {
          if (rc.assignee_id !== actor.userId)
            return reject(
              e.id,
              'RECOUNT_RESTRICTED',
              'This item is under recount by another reviewer',
            );
          round = rc.round;
        }
      }
    }
    if (e.kind === 'damaged') {
      // الصورة ملف damage_photo من الشركة رفعه المستخدم نفسه (RLS يخفي ملفات الشركات الأخرى).
      // The photo is a damage_photo file of this company uploaded by the same user (RLS hides other companies' files).
      const f = await trx
        .selectFrom('files')
        .select(['purpose', 'created_by'])
        .where('id', '=', e.photoFileId)
        .executeTakeFirst();
      if (!f || f.purpose !== 'damage_photo' || f.created_by !== actor.userId)
        return reject(
          e.id,
          'INVALID_PHOTO',
          'The photo must be your own uploaded damage_photo file',
        );
      photoFileId = e.photoFileId;
    }
    let factor = '1';
    // مسح باركود تعبئة بلا unitId صريح يختار الوحدة ومعاملها بالخادم (طابور الموبايل يعمل بذلك).
    // Scanning a pack barcode without an explicit unitId selects the unit and factor server-side
    // (the mobile offline queue works through this). An explicit unitId is the counter's deliberate override.
    const scannedUnit =
      !e.unitId && itemId
        ? await trx
            .selectFrom('item_units')
            .select(['id', 'factor'])
            .where('barcode', 'in', candidates)
            .where('item_id', '=', itemId)
            .executeTakeFirst()
        : undefined;
    if (scannedUnit) {
      unitId = scannedUnit.id;
      factor = scannedUnit.factor;
    }
    if (e.unitId) {
      if (!itemId)
        return reject(e.id, 'UNIT_NOT_ALLOWED', 'A unit cannot be used with an unknown barcode');
      const unit = await trx
        .selectFrom('item_units')
        .select(['id', 'factor'])
        .where('id', '=', e.unitId)
        .where('item_id', '=', itemId)
        .executeTakeFirst();
      if (!unit) return reject(e.id, 'INVALID_UNIT', 'The unit does not belong to this item');
      unitId = unit.id;
      factor = unit.factor;
    }
    if (e.locationId) {
      const loc = await trx
        .selectFrom('locations')
        .select('id')
        .where('id', '=', e.locationId)
        .where('warehouse_id', '=', task.warehouse_id)
        .where('active', '=', true)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (!loc)
        return reject(
          e.id,
          'INVALID_LOCATION',
          'The location does not belong to the task warehouse',
        );
      locationId = loc.id;
    }
    quantity = e.quantity;
    baseQuantity = toBaseQuantity(e.quantity, factor);
  }

  const inserted = await trx
    .insertInto('audit_records')
    .values({
      id: e.id,
      company_id: actor.companyId,
      task_id: task.id,
      user_id: actor.userId,
      kind: e.kind,
      location_id: locationId,
      item_id: itemId,
      barcode,
      quantity,
      unit_id: unitId,
      base_quantity: baseQuantity,
      voids_id: voidsId,
      photo_file_id: photoFileId,
      round,
      note: e.note ?? null,
      scanned_at: new Date(e.scannedAt),
    })
    .onConflict((oc) => oc.column('id').doNothing())
    .returning('id')
    .executeTakeFirst();
  if (inserted) {
    if (e.kind === 'count' && unknownItem && barcode !== null && baseQuantity !== null)
      await captureUnknown(trx, actor, task.id, barcode, baseQuantity, locationId);
    return { id: e.id, status: 'created', ...(e.kind !== 'void' ? { unknownItem } : {}) };
  }

  // المعرّف موجود: إعادة إرسال مطابقة = مكرر ناجح، وإلا المعرّف مُعاد استعماله.
  // The id exists: an identical payload is a successful duplicate; otherwise the id was reused.
  const prev = await trx
    .selectFrom('audit_records')
    .selectAll()
    .where('id', '=', e.id)
    .executeTakeFirst();
  const same =
    prev &&
    prev.task_id === task.id &&
    prev.user_id === actor.userId &&
    prev.kind === e.kind &&
    prev.barcode === barcode &&
    prev.item_id === itemId &&
    prev.unit_id === unitId &&
    prev.location_id === locationId &&
    prev.voids_id === voidsId &&
    prev.photo_file_id === photoFileId &&
    (prev.quantity === null
      ? quantity === null
      : quantity !== null && Number(prev.quantity) === Number(quantity)) &&
    sameInstant(prev.scanned_at, e.scannedAt);
  if (same) return { id: e.id, status: 'duplicate' };
  return reject(
    e.id,
    'IDEMPOTENCY_KEY_REUSED',
    'This event id was already used for a different event',
  );
};

// استقبال دفعة أحداث مسح. المهمة قيد التنفيذ والمستخدم من مسندَيها، وإلا 409/404.
// Ingest a batch of scan events. The task must be running and the user an assignee, else 409/404.
export const submitScans = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  batch: ScanBatch,
  seeAll = false,
): Promise<ScanResult[]> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    // المسند يعدّ، والمشرف صاحب read_all يعدّ أيضًا ولو لم يُسند؛ غيرهما 404 بلا كشف.
    // An assignee counts, and a read_all supervisor counts too even unassigned; anyone else gets a non-revealing 404.
    const task = await loadVisible(trx, actor, taskId, seeAll);
    if (task.status !== 'in_progress')
      throw new AppError('TASK_NOT_RUNNING', 409, 'The task is not in progress', {
        status: task.status,
      });
    const scope = await loadTaskScope(trx, task);
    const results: ScanResult[] = [];
    // بالتسلسل: إلغاء داخل الدفعة يرى العدّ الذي قبله. Sequential: a void in the batch sees the count before it.
    for (const e of batch.events) results.push(await handleEvent(trx, actor, task, scope, e));
    return results;
  });

export const listScans = (
  deps: TaskDeps,
  actor: Actor,
  taskId: string,
  seeAll: boolean,
  query: ScanListQuery,
): Promise<{ data: ScanView[]; meta: PageMeta }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    await loadVisible(trx, actor, taskId, seeAll);
    // الموظف يرى سجلاته فقط ولو طلب مستخدماً آخر. A non-privileged user sees only their own records, whatever userId they ask for.
    const userId = seeAll ? query.userId : actor.userId;
    let base = trx.selectFrom('audit_records as r').where('r.task_id', '=', taskId);
    if (userId) base = base.where('r.user_id', '=', userId);
    if (query.kind) base = base.where('r.kind', '=', query.kind);
    const total = Number(
      (await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n,
    );
    const rows = await base
      .innerJoin('users as u', 'u.id', 'r.user_id')
      .leftJoin('items as i', 'i.id', 'r.item_id')
      .leftJoin('item_units as un', 'un.id', 'r.unit_id')
      .leftJoin('locations as l', 'l.id', 'r.location_id')
      .select((eb) => [
        'r.id',
        'r.kind',
        'r.user_id',
        'u.display_name as user_name',
        'r.barcode',
        'r.item_id',
        'r.unit_id',
        'i.name as item_name',
        'r.quantity',
        'un.name as unit_name',
        'r.base_quantity',
        'l.code as location_code',
        'r.voids_id',
        'r.photo_file_id',
        'r.note',
        'r.scanned_at',
        'r.received_at',
        eb
          .exists(
            eb.selectFrom('audit_records as v').select('v.id').whereRef('v.voids_id', '=', 'r.id'),
          )
          .as('voided'),
      ])
      .orderBy('r.received_at', 'desc')
      .orderBy('r.id', 'desc')
      .limit(query.pageSize)
      .offset(offsetOf(query.page, query.pageSize))
      .execute();
    const packByBarcode = await resolvedPackUnits(
      trx,
      rows.filter((r) => !r.item_id && !r.unit_id && r.barcode).map((r) => r.barcode as string),
    );
    const data: ScanView[] = rows.map((r) => {
      // مجهول صار باركود تعبئة: اعرض الصنف والوحدة والأساسي بالمعامل كما تحسب النتائج.
      // An unknown that became a pack barcode: show item, unit and base by the factor, as results count it.
      const pack = !r.item_id && !r.unit_id && r.barcode ? packByBarcode.get(r.barcode) : undefined;
      return {
        id: r.id,
        kind: r.kind,
        userId: r.user_id,
        userName: r.user_name,
        barcode: r.barcode,
        itemId: r.item_id ?? pack?.itemId ?? null,
        itemName: r.item_name ?? pack?.itemName ?? null,
        quantity: r.quantity,
        unitName: r.unit_name ?? pack?.unitName ?? null,
        baseQuantity:
          pack && r.quantity !== null
            ? new Decimal(r.quantity).times(pack.factor).toFixed()
            : r.base_quantity,
        locationCode: r.location_code,
        voidsId: r.voids_id,
        voided: Boolean(r.voided),
        photoFileId: r.photo_file_id,
        note: r.note,
        scannedAt: new Date(r.scanned_at).toISOString(),
        receivedAt: new Date(r.received_at).toISOString(),
      };
    });
    return { data, meta: pageMeta(query.page, query.pageSize, total) };
  });
