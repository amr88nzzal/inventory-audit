import { createHash } from 'node:crypto';
import { normalizeSearch } from '@inventory/shared';
import type {
  PosCategory,
  PosConnectionInput,
  PosConnectionView,
  PosItem,
  PosSupplier,
  PosSyncCounts,
  PosSyncRunView,
  PosUnit,
  PosWarehouse,
} from '@inventory/shared';
import type { Kysely, Transaction } from 'kysely';
import type { AppConfig } from '../../config';
import { createFieldCrypto } from '../../crypto/encryption';
import type { FieldCrypto } from '../../crypto/encryption';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';
import { searchTextOf } from '../items';
import { bindSnapshot } from '../tasks';
import { PosClient } from './client';
import type { PosFetch } from './client';

// مزامنة الكتالوج من نقطة البيع: معاينة فروقات ثم تطبيق بمعرّف خارجي ثابت،
// فإعادة المزامنة تحدّث ولا تضاعف ولا تحذف بيانات محلية؛ المحذوف هناك يُعطَّل فقط.
// Catalog sync from the POS: preview the diff, then apply by stable external id, so
// re-syncing updates without duplicating or deleting local data; a POS deletion
// only deactivates locally.

export interface Actor {
  companyId: string;
  userId: string;
}
export interface PosSyncDeps {
  db: Kysely<Database>;
  config: AppConfig;
  fetchFn?: PosFetch;
}
type Trx = Transaction<Database>;

const hashOf = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex');

const cryptoOf = (deps: PosSyncDeps): FieldCrypto => {
  try {
    return createFieldCrypto(deps.config.encryption);
  } catch {
    throw new AppError(
      'POS_ENCRYPTION_NOT_CONFIGURED',
      500,
      'مفاتيح تشفير الخادم (ENCRYPTION_KEYS) غير مضبوطة؛ لا يمكن حفظ مفتاح نقطة البيع',
    );
  }
};
const keyContext = (companyId: string): string => `pos-api-key:${companyId}`;

interface ConnectionRow {
  base_url: string;
  api_key_enc: string;
  api_key_hint: string;
  enabled: boolean;
  tenant_name: string | null;
  last_test_at: Date | null;
  last_test_ok: boolean | null;
  last_sync_at: Date | null;
  last_status: string | null;
}

export const loadConnection = (trx: Trx): Promise<ConnectionRow | undefined> =>
  trx.selectFrom('pos_connections').selectAll().executeTakeFirst();

const toView = (row: ConnectionRow | undefined): PosConnectionView => ({
  configured: row !== undefined,
  baseUrl: row?.base_url ?? null,
  hasApiKey: row !== undefined,
  apiKeyHint: row?.api_key_hint ?? null,
  enabled: row?.enabled ?? true,
  tenantName: row?.tenant_name ?? null,
  lastTestAt: row?.last_test_at ? new Date(row.last_test_at).toISOString() : null,
  lastTestOk: row?.last_test_ok ?? null,
  lastSyncAt: row?.last_sync_at ? new Date(row.last_sync_at).toISOString() : null,
  lastStatus: row?.last_status ?? null,
});

export const getConnection = (deps: PosSyncDeps, actor: Actor): Promise<PosConnectionView> =>
  withTenant(deps.db, actor, async ({ trx }) => toView(await loadConnection(trx)));

export const saveConnection = (
  deps: PosSyncDeps,
  actor: Actor,
  input: PosConnectionInput,
): Promise<PosConnectionView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const current = await loadConnection(trx);
    if (!current && !input.apiKey)
      throw new AppError('POS_KEY_REQUIRED', 400, 'مفتاح نقطة البيع مطلوب عند أول إعداد');
    const crypto = cryptoOf(deps);
    const enc = input.apiKey
      ? crypto.encrypt(input.apiKey, keyContext(actor.companyId))
      : current!.api_key_enc;
    const hint = input.apiKey ? input.apiKey.slice(-4) : current!.api_key_hint;
    const values = {
      company_id: actor.companyId,
      base_url: input.baseUrl,
      api_key_enc: enc,
      api_key_hint: hint,
      enabled: input.enabled,
      updated_at: new Date(),
      updated_by: actor.userId,
    };
    if (current) {
      await trx
        .updateTable('pos_connections')
        .set((eb) => ({ ...values, version: eb('version', '+', 1) }))
        .execute();
    } else {
      await trx
        .insertInto('pos_connections')
        .values({ ...values, created_by: actor.userId })
        .execute();
    }
    await recordAudit(trx, actor, {
      action: 'pos.save',
      entityType: 'pos_connection',
      entityId: actor.companyId,
      details: { baseUrl: input.baseUrl, keyChanged: input.apiKey !== undefined },
    });
    return toView(await loadConnection(trx));
  });

export const clientOf = async (
  deps: PosSyncDeps,
  actor: Actor,
): Promise<{ client: PosClient; row: ConnectionRow }> => {
  const row = await withTenant(deps.db, actor, ({ trx }) => loadConnection(trx));
  if (!row)
    throw new AppError('POS_NOT_CONFIGURED', 400, 'اربط نقطة البيع أولاً من إعدادات المزامنة');
  if (!row.enabled) throw new AppError('POS_DISABLED', 400, 'ربط نقطة البيع معطَّل في الإعدادات');
  let apiKey: string;
  try {
    apiKey = cryptoOf(deps).decrypt(row.api_key_enc, keyContext(actor.companyId));
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      'POS_KEY_UNREADABLE',
      500,
      'تعذّر فك تشفير مفتاح نقطة البيع؛ أعد حفظه من الإعدادات',
    );
  }
  return {
    client: new PosClient({
      baseUrl: row.base_url,
      apiKey,
      ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}),
    }),
    row,
  };
};

export const logRun = async (
  deps: PosSyncDeps,
  actor: Actor,
  kind: PosSyncRunView['kind'],
  status: 'ok' | 'failed',
  counts: unknown,
  error: string | null,
  startedAt: Date,
): Promise<void> => {
  await withTenant(deps.db, actor, async ({ trx }) => {
    await trx
      .insertInto('pos_sync_runs')
      .values({
        id: newId(),
        company_id: actor.companyId,
        kind,
        status,
        counts: counts === null ? null : JSON.stringify(counts),
        error,
        started_at: startedAt,
        finished_at: new Date(),
        created_by: actor.userId,
      })
      .execute();
  });
};

export const listRuns = (deps: PosSyncDeps, actor: Actor): Promise<PosSyncRunView[]> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const rows = await trx
      .selectFrom('pos_sync_runs')
      .selectAll()
      .orderBy('started_at', 'desc')
      .limit(20)
      .execute();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      counts: (r.counts as PosSyncRunView['counts']) ?? null,
      error: r.error,
      startedAt: new Date(r.started_at).toISOString(),
      finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    }));
  });

export const testConnection = async (
  deps: PosSyncDeps,
  actor: Actor,
): Promise<{ tenantName: string; apiVersion: number }> => {
  const startedAt = new Date();
  try {
    const { client } = await clientOf(deps, actor);
    const ping = await client.ping();
    await withTenant(deps.db, actor, async ({ trx }) => {
      await trx
        .updateTable('pos_connections')
        .set({ tenant_name: ping.tenant.name, last_test_at: new Date(), last_test_ok: true })
        .execute();
    });
    await logRun(deps, actor, 'test', 'ok', { tenant: ping.tenant.name }, null, startedAt);
    return { tenantName: ping.tenant.name, apiVersion: ping.apiVersion };
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'فشل اختبار الاتصال بنقطة البيع';
    await withTenant(deps.db, actor, async ({ trx }) => {
      await trx
        .updateTable('pos_connections')
        .set({ last_test_at: new Date(), last_test_ok: false, last_status: message })
        .execute();
    }).catch(() => undefined);
    await logRun(deps, actor, 'test', 'failed', null, message, startedAt).catch(() => undefined);
    throw err;
  }
};

// ————— الكتالوج المطلوب وتحويله لصورة محلية مرغوبة —————

interface Catalog {
  warehouses: PosWarehouse[];
  units: PosUnit[];
  categories: PosCategory[];
  suppliers: PosSupplier[];
  items: PosItem[];
}

const fetchCatalog = async (client: PosClient): Promise<Catalog> => {
  const [warehouses, units, categories, suppliers, items] = await Promise.all([
    client.warehouses(),
    client.units(),
    client.categories(),
    client.suppliers(),
    client.items(),
  ]);
  return { warehouses, units, categories, suppliers, items };
};

interface DesiredItem {
  externalId: string;
  code: string;
  name: string;
  barcode: string;
  aliases: string[];
  baseUnit: string;
  price: string | null;
  category: string | null;
  supplier: string | null;
  active: boolean;
  packUnits: { name: string; factor: string; barcode: string | null; unitExternalId: string }[];
}

const categoryPath = (cat: PosCategory, byId: Map<string, PosCategory>): string => {
  const parts = [cat.nameAr];
  let parent = cat.parentId ? byId.get(cat.parentId) : undefined;
  const seen = new Set([cat.id]);
  while (parent && !seen.has(parent.id)) {
    parts.unshift(parent.nameAr);
    seen.add(parent.id);
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  return parts.join(' / ');
};

// صنف نقطة بيع بأنواع يصبح صنفاً محلياً لكل نوع له باركودات؛ بلا أنواع صنف واحد.
// A POS item with variants becomes one local item per variant that has barcodes;
// without variants it is a single local item.
const desiredItems = (catalog: Catalog, counts: PosSyncCounts): DesiredItem[] => {
  const unitName = new Map(catalog.units.map((u) => [u.id, u.nameAr]));
  const catById = new Map(catalog.categories.map((c) => [c.id, c]));
  const supplierName = new Map(catalog.suppliers.map((s) => [s.id, s.nameAr]));
  const out: DesiredItem[] = [];
  for (const item of catalog.items) {
    if (item.nature === 'service') {
      counts.skipped.push({ itemCode: item.code, reason: 'صنف خدمة بلا مخزون' });
      continue;
    }
    const variants =
      item.variants.length > 0
        ? item.variants.filter((v) => item.barcodes.some((b) => b.variantId === v.id))
        : [null];
    if (variants.length === 0) {
      counts.skipped.push({ itemCode: item.code, reason: 'أنواع بلا باركودات' });
      continue;
    }
    for (const variant of variants) {
      const barcodes = item.barcodes.filter((b) => (b.variantId ?? null) === (variant?.id ?? null));
      const baseBarcodes = barcodes.filter((b) => b.unitId === item.baseUnitId);
      const barcode = baseBarcodes[0]?.barcode ?? barcodes[0]?.barcode ?? item.code;
      const packUnits: DesiredItem['packUnits'] = [];
      for (const u of item.units) {
        if (Number(u.factor) <= 1) continue;
        const name = unitName.get(u.unitId) ?? 'وحدة تعبئة';
        const unitBarcodes = barcodes.filter((b) => b.unitId === u.unitId);
        if (unitBarcodes.length === 0) {
          packUnits.push({ name, factor: u.factor, barcode: null, unitExternalId: u.unitId });
        } else {
          unitBarcodes.forEach((b, i) =>
            packUnits.push({
              name: i === 0 ? name : `${name} ${i + 1}`,
              factor: u.factor,
              barcode: b.barcode,
              unitExternalId: u.unitId,
            }),
          );
        }
      }
      const aliasSet = new Set<string>();
      for (const b of baseBarcodes.slice(1)) aliasSet.add(b.barcode);
      for (const b of barcodes) {
        if (b.barcode === barcode) continue;
        const unit = item.units.find((u) => u.unitId === b.unitId);
        if (!unit || Number(unit.factor) <= 1) aliasSet.add(b.barcode);
      }
      aliasSet.delete(barcode);
      const basePrice = item.units.find((u) => u.unitId === item.baseUnitId)?.price ?? null;
      out.push({
        externalId: variant ? `${item.id}:${variant.id}` : item.id,
        code: variant?.code ? `${item.code}-${variant.code}` : item.code,
        name: variant ? `${item.nameAr} ${variant.nameAr}` : item.nameAr,
        barcode,
        aliases: [...aliasSet],
        baseUnit: unitName.get(item.baseUnitId) ?? 'قطعة',
        price: basePrice,
        category:
          item.groupId && catById.has(item.groupId)
            ? categoryPath(catById.get(item.groupId)!, catById)
            : null,
        supplier: item.supplierId ? (supplierName.get(item.supplierId) ?? null) : null,
        active: item.isActive && !item.deletedAt,
        packUnits: packUnits.slice(0, 10),
      });
    }
  }
  return out;
};

const emptyCounts = (): PosSyncCounts => ({
  warehouses: { created: 0, updated: 0, unchanged: 0 },
  units: { created: 0, updated: 0, unchanged: 0 },
  categories: { created: 0, updated: 0, unchanged: 0 },
  suppliers: { created: 0, updated: 0, unchanged: 0 },
  items: { created: 0, updated: 0, unchanged: 0, deactivated: 0 },
  conflicts: [],
  skipped: [],
});

interface Link {
  entity_type: string;
  external_id: string;
  local_id: string | null;
  local_name: string | null;
  content_hash: string;
}

const loadLinks = async (trx: Trx): Promise<Map<string, Link>> => {
  const rows = await trx.selectFrom('pos_entity_links').selectAll().execute();
  return new Map(rows.map((r) => [`${r.entity_type}:${r.external_id}`, r]));
};

const upsertLink = async (
  trx: Trx,
  actor: Actor,
  entityType: Link['entity_type'],
  externalId: string,
  externalCode: string | null,
  localId: string | null,
  localName: string | null,
  contentHash: string,
): Promise<void> => {
  const existing = await trx
    .selectFrom('pos_entity_links')
    .select('id')
    .where('entity_type', '=', entityType as never)
    .where('external_id', '=', externalId)
    .executeTakeFirst();
  const values = {
    external_code: externalCode,
    local_id: localId,
    local_name: localName,
    content_hash: contentHash,
    last_synced_at: new Date(),
    updated_at: new Date(),
  };
  if (existing) {
    await trx.updateTable('pos_entity_links').set(values).where('id', '=', existing.id).execute();
  } else {
    await trx
      .insertInto('pos_entity_links')
      .values({
        id: newId(),
        company_id: actor.companyId,
        entity_type: entityType as never,
        external_id: externalId,
        ...values,
      })
      .execute();
  }
};

// خطة المزامنة: مقارنة المرغوب بالروابط والحالة المحلية. المعاينة تعرضها،
// والتطبيق ينفذها في معاملة واحدة. تعارض باركود مع صنف محلي غير مربوط يوقف
// ذلك الصنف وحده ويُبلَّغ، لا يفشل المزامنة كلها.
// The sync plan: desired vs links/local state. Preview shows it, apply executes
// it in one transaction. A barcode conflict with an unlinked local item stops
// that item alone and is reported; it does not fail the whole sync.
interface Plan {
  counts: PosSyncCounts;
  desired: DesiredItem[];
  catalog: Catalog;
}

const planSync = async (trx: Trx, catalog: Catalog): Promise<Plan> => {
  const counts = emptyCounts();
  const links = await loadLinks(trx);
  const desired = desiredItems(catalog, counts);

  const simple = (
    type: 'warehouse' | 'unit' | 'category' | 'supplier',
    rows: { id: string }[],
    bucket: { created: number; updated: number; unchanged: number },
  ): void => {
    for (const row of rows) {
      const link = links.get(`${type}:${row.id}`);
      if (!link) bucket.created++;
      else if (link.content_hash !== hashOf(row)) bucket.updated++;
      else bucket.unchanged++;
    }
  };
  simple('warehouse', catalog.warehouses, counts.warehouses);
  simple('unit', catalog.units, counts.units);
  simple('category', catalog.categories, counts.categories);
  simple('supplier', catalog.suppliers, counts.suppliers);

  // مالك كل باركود محلي حيّ، لكشف التعارض قبل أي كتابة.
  // Owner of every live local barcode, to detect conflicts before any write.
  const owner = new Map<string, string>();
  const localItems = await trx
    .selectFrom('items')
    .select(['id', 'barcode', 'sku', 'active'])
    .where('deleted_at', 'is', null)
    .execute();
  for (const i of localItems) owner.set(i.barcode, i.id);
  const aliases = await trx
    .selectFrom('item_barcodes')
    .select(['item_id', 'barcode'])
    .where('deleted_at', 'is', null)
    .execute();
  for (const a of aliases) if (!owner.has(a.barcode)) owner.set(a.barcode, a.item_id);
  const unitBarcodes = await trx
    .selectFrom('item_units')
    .select(['item_id', 'barcode'])
    .where('barcode', 'is not', null)
    .execute();
  for (const u of unitBarcodes)
    if (u.barcode && !owner.has(u.barcode)) owner.set(u.barcode, u.item_id);
  const skuOwner = new Map(
    localItems.filter((i) => i.sku).map((i) => [i.sku!.toLowerCase(), i.id]),
  );
  const localById = new Map(localItems.map((i) => [i.id, i]));

  const seenBarcodes = new Map<string, string>();
  for (const d of desired) {
    const link = links.get(`item:${d.externalId}`);
    const localId = link?.local_id ?? null;
    let conflict: string | null = null;
    for (const b of [
      d.barcode,
      ...d.aliases,
      ...(d.packUnits.map((u) => u.barcode).filter(Boolean) as string[]),
    ]) {
      const seen = seenBarcodes.get(b);
      if (seen && seen !== d.externalId) conflict = 'باركود مكرر داخل بيانات نقطة البيع';
      const o = owner.get(b);
      if (o && o !== localId) conflict = 'الباركود مستعمل لصنف محلي آخر غير مربوط بهذا الصنف';
      seenBarcodes.set(b, d.externalId);
    }
    const skuHit = skuOwner.get(d.code.toLowerCase());
    if (skuHit && skuHit !== localId) conflict = 'رمز الصنف مستعمل لصنف محلي آخر';
    if (conflict) {
      counts.conflicts.push({ barcode: d.barcode, itemCode: d.code, reason: conflict });
      continue;
    }
    if (!link || !localId || !localById.has(localId)) counts.items.created++;
    else if (link.content_hash !== hashOf(d)) {
      counts.items.updated++;
      if (!d.active && localById.get(localId)!.active) counts.items.deactivated++;
    } else counts.items.unchanged++;
  }
  return { counts, desired, catalog };
};

export const previewSync = async (deps: PosSyncDeps, actor: Actor): Promise<PosSyncCounts> => {
  const startedAt = new Date();
  try {
    const { client } = await clientOf(deps, actor);
    const catalog = await fetchCatalog(client);
    const plan = await withTenant(deps.db, actor, ({ trx }) => planSync(trx, catalog));
    await logRun(deps, actor, 'preview', 'ok', plan.counts, null, startedAt);
    return plan.counts;
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'فشلت معاينة مزامنة نقطة البيع';
    await logRun(deps, actor, 'preview', 'failed', null, message, startedAt).catch(() => undefined);
    throw err;
  }
};

const warehouseCode = (w: PosWarehouse): string => {
  const raw =
    w.code ?? (w.branchCode ? `${w.branchCode}-${w.nameEn ?? w.nameAr}` : (w.nameEn ?? w.nameAr));
  const clean = raw
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || `POS-${w.id.slice(0, 8)}`;
};

export const applySync = async (deps: PosSyncDeps, actor: Actor): Promise<PosSyncCounts> => {
  const startedAt = new Date();
  try {
    const { client } = await clientOf(deps, actor);
    const catalog = await fetchCatalog(client);
    const counts = await withTenant(deps.db, actor, async ({ trx }) => {
      const plan = await planSync(trx, catalog);
      const links = await loadLinks(trx);
      const conflicted = new Set(plan.counts.conflicts.map((c) => c.itemCode));

      // المستودعات: إنشاء أو تحديث الاسم/النشاط؛ الكود المحلي لا يتغير بعد الربط.
      // Warehouses: create, or update name/active; the local code never changes after linking.
      for (const w of catalog.warehouses) {
        const link = links.get(`warehouse:${w.id}`);
        let localId = link?.local_id ?? null;
        const alive = localId
          ? await trx
              .selectFrom('warehouses')
              .select('id')
              .where('id', '=', localId)
              .where('deleted_at', 'is', null)
              .executeTakeFirst()
          : undefined;
        if (!alive) {
          localId = newId();
          let code = warehouseCode(w);
          const clash = await trx
            .selectFrom('warehouses')
            .select('id')
            .where('deleted_at', 'is', null)
            .where((eb) => eb.fn('lower', ['code']), '=', code.toLowerCase())
            .executeTakeFirst();
          if (clash) code = `${code}-${w.id.slice(0, 6)}`.slice(0, 46);
          await trx
            .insertInto('warehouses')
            .values({
              id: localId,
              company_id: actor.companyId,
              code,
              name: w.nameAr,
              search_text: normalizeSearch(`${code} ${w.nameAr}`),
              active: w.isActive && !w.deletedAt,
              created_by: actor.userId,
              updated_by: actor.userId,
              deleted_at: null,
            })
            .execute();
        } else {
          await trx
            .updateTable('warehouses')
            .set((eb) => ({
              name: w.nameAr,
              active: w.isActive && !w.deletedAt,
              version: eb('version', '+', 1),
              updated_at: new Date(),
              updated_by: actor.userId,
            }))
            .where('id', '=', localId)
            .execute();
        }
        await upsertLink(trx, actor, 'warehouse', w.id, w.code, localId, null, hashOf(w));
      }

      // قوالب الوحدات: وحدة نقطة البيع بلا معامل؛ القالب يُنشأ من استعمالها وحدةَ
      // تعبئة بمعامل، وأول معامل يراه يصبح الافتراضي ولا يُكتب فوق قالب قائم.
      // Unit templates: a POS unit has no factor; the template is created from its
      // pack use with a factor, the first factor seen becomes the default, and an
      // existing template is never overwritten.
      const templateByUnit = new Map<string, string>();
      const factorByUnit = new Map<string, string>();
      for (const item of catalog.items)
        for (const u of item.units)
          if (Number(u.factor) > 1 && !factorByUnit.has(u.unitId))
            factorByUnit.set(u.unitId, u.factor);
      for (const u of catalog.units) {
        const link = links.get(`unit:${u.id}`);
        let localId = link?.local_id ?? null;
        const factor = factorByUnit.get(u.id);
        if (!localId && factor) {
          const existing = await trx
            .selectFrom('unit_templates')
            .select('id')
            .where('deleted_at', 'is', null)
            .where((eb) => eb.fn('lower', ['name']), '=', u.nameAr.toLowerCase())
            .executeTakeFirst();
          if (existing) {
            localId = existing.id;
          } else {
            localId = newId();
            await trx
              .insertInto('unit_templates')
              .values({
                id: localId,
                company_id: actor.companyId,
                name: u.nameAr,
                default_factor: factor,
                description: 'من نقطة البيع',
                created_by: actor.userId,
                updated_by: actor.userId,
                deleted_at: null,
              })
              .execute();
          }
        }
        if (localId) templateByUnit.set(u.id, localId);
        await upsertLink(trx, actor, 'unit', u.id, u.code, localId, u.nameAr, hashOf(u));
      }

      // الفئات والموردون أسماء على الأصناف: الرابط يحفظ الاسم المحلي الحالي.
      // Categories and suppliers are names on items: the link stores the local name.
      const catById = new Map(catalog.categories.map((c) => [c.id, c]));
      for (const c of catalog.categories)
        await upsertLink(
          trx,
          actor,
          'category',
          c.id,
          c.code,
          null,
          categoryPath(c, catById),
          hashOf(c),
        );
      for (const s of catalog.suppliers)
        await upsertLink(trx, actor, 'supplier', s.id, s.code, null, s.nameAr, hashOf(s));

      // الأصناف: تحديث الحقول والبدائل ووحدات التعبئة للمرتبط، وإنشاء للجديد.
      // وحدة تعبئة لها سجلات عدّ لا تُحذف إن غابت من نقطة البيع؛ يبقى أثرها.
      // Items: update fields/aliases/pack units for linked, create for new. A pack
      // unit with count records is never removed when it vanishes from the POS.
      for (const d of plan.desired) {
        if (conflicted.has(d.code)) continue;
        const link = links.get(`item:${d.externalId}`);
        let localId = link?.local_id ?? null;
        const alive = localId
          ? await trx
              .selectFrom('items')
              .select('id')
              .where('id', '=', localId)
              .where('deleted_at', 'is', null)
              .executeTakeFirst()
          : undefined;
        const fields = {
          barcode: d.barcode,
          sku: d.code,
          name: d.name,
          search_text: searchTextOf({
            barcode: d.barcode,
            sku: d.code,
            name: d.name,
            category: d.category,
            supplier: d.supplier,
          }),
          price: d.price,
          supplier: d.supplier,
          category: d.category,
          base_unit: d.baseUnit,
          active: d.active,
          source: 'pos' as const,
          import_hidden: false,
          updated_at: new Date(),
          updated_by: actor.userId,
        };
        if (!alive) {
          localId = newId();
          await trx
            .insertInto('items')
            .values({
              id: localId,
              company_id: actor.companyId,
              ...fields,
              account_no: null,
              tolerance_pct: null,
              created_by: actor.userId,
              deleted_at: null,
            })
            .execute();
        } else if (link!.content_hash !== hashOf(d)) {
          await trx
            .updateTable('items')
            .set((eb) => ({ ...fields, version: eb('version', '+', 1) }))
            .where('id', '=', localId)
            .execute();
        } else {
          await upsertLink(trx, actor, 'item', d.externalId, d.code, localId, null, hashOf(d));
          continue;
        }

        const itemLocalId: string = localId!;
        // البدائل: مزامنة كاملة لبدائل هذا الصنف (حذف ناعم للغائب، إحياء/إنشاء للحاضر).
        // Aliases: full sync of this item's aliases (soft-delete absent, revive/create present).
        const currentAliases = await trx
          .selectFrom('item_barcodes')
          .selectAll()
          .where('item_id', '=', itemLocalId)
          .execute();
        for (const a of currentAliases) {
          if (!d.aliases.includes(a.barcode) && !a.deleted_at)
            await trx
              .updateTable('item_barcodes')
              .set({ deleted_at: new Date(), updated_at: new Date(), updated_by: actor.userId })
              .where('id', '=', a.id)
              .execute();
        }
        for (const barcode of d.aliases) {
          const hit = currentAliases.find((a) => a.barcode === barcode);
          if (hit) {
            if (hit.deleted_at)
              await trx
                .updateTable('item_barcodes')
                .set({ deleted_at: null, updated_at: new Date(), updated_by: actor.userId })
                .where('id', '=', hit.id)
                .execute();
          } else {
            await trx
              .insertInto('item_barcodes')
              .values({
                id: newId(),
                company_id: actor.companyId,
                item_id: itemLocalId,
                barcode,
                created_by: actor.userId,
                updated_by: actor.userId,
                deleted_at: null,
              })
              .execute();
          }
        }

        // وحدات التعبئة: مطابقة بالاسم، تحديث معامل/باركود/قالب، وحذف الغائب بلا سجلات.
        // Pack units: match by name, update factor/barcode/template, remove absent unused.
        const currentUnits = await trx
          .selectFrom('item_units')
          .selectAll()
          .where('item_id', '=', itemLocalId)
          .execute();
        const wantedNames = new Set(d.packUnits.map((u) => u.name.toLowerCase()));
        for (const u of currentUnits) {
          if (wantedNames.has(u.name.toLowerCase())) continue;
          const used = await trx
            .selectFrom('audit_records')
            .select('unit_id')
            .where('unit_id', '=', u.id)
            .executeTakeFirst();
          if (!used) await trx.deleteFrom('item_units').where('id', '=', u.id).execute();
          else if (u.barcode)
            await trx
              .updateTable('item_units')
              .set({ barcode: null })
              .where('id', '=', u.id)
              .execute();
        }
        for (const u of d.packUnits) {
          const hit = currentUnits.find((c) => c.name.toLowerCase() === u.name.toLowerCase());
          const templateId = templateByUnit.get(u.unitExternalId) ?? null;
          if (hit) {
            await trx
              .updateTable('item_units')
              .set({ name: u.name, factor: u.factor, barcode: u.barcode, template_id: templateId })
              .where('id', '=', hit.id)
              .execute();
          } else {
            await trx
              .insertInto('item_units')
              .values({
                id: newId(),
                company_id: actor.companyId,
                item_id: itemLocalId,
                name: u.name,
                factor: u.factor,
                barcode: u.barcode,
                template_id: templateId,
                created_by: actor.userId,
              })
              .execute();
          }
        }
        await upsertLink(trx, actor, 'item', d.externalId, d.code, localId, null, hashOf(d));
      }

      await trx
        .updateTable('pos_connections')
        .set({ last_sync_at: new Date(), last_status: 'ok' })
        .execute();
      await recordAudit(trx, actor, {
        action: 'pos.apply',
        entityType: 'pos_connection',
        entityId: actor.companyId,
        details: { items: plan.counts.items, conflicts: plan.counts.conflicts.length },
      });
      return plan.counts;
    });
    await logRun(deps, actor, 'apply', 'ok', counts, null, startedAt);
    return counts;
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'فشلت مزامنة نقطة البيع';
    await logRun(deps, actor, 'apply', 'failed', null, message, startedAt).catch(() => undefined);
    throw err;
  }
};

// أرصدة مستودع كلقطة لمهمة مسودة: المستودع المحلي يجب أن يكون مربوطاً بنقطة
// البيع، والصنف غير المربوط يُبلَّغ ولا يُنشأ بصمت.
// Warehouse balances as a snapshot for a draft task: the local warehouse must be
// POS-linked, and an unlinked item is reported, never silently created.
export const syncTaskBalances = async (
  deps: PosSyncDeps,
  actor: Actor,
  taskId: string,
): Promise<{ bound: number; skipped: number; asOf: string | null }> => {
  const startedAt = new Date();
  try {
    const task = await withTenant(deps.db, actor, async ({ trx }) => {
      const row = await trx
        .selectFrom('audit_tasks')
        .select(['id', 'warehouse_id', 'status'])
        .where('id', '=', taskId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (!row) throw new AppError('NOT_FOUND', 404, 'المهمة غير موجودة');
      if (row.status !== 'draft')
        throw new AppError('TASK_NOT_EDITABLE', 409, 'أرصدة نقطة البيع تُربط بمهمة مسودة فقط');
      const link = await trx
        .selectFrom('pos_entity_links')
        .selectAll()
        .where('entity_type', '=', 'warehouse')
        .where('local_id', '=', row.warehouse_id)
        .executeTakeFirst();
      if (!link)
        throw new AppError(
          'POS_WAREHOUSE_UNLINKED',
          400,
          'مستودع المهمة غير مربوط بنقطة البيع؛ زامِن الكتالوج أولاً',
        );
      return { warehouseExternalId: link.external_id };
    });
    const { client } = await clientOf(deps, actor);
    const { rows, asOf } = await client.balances(task.warehouseExternalId);
    const result = await withTenant(deps.db, actor, async ({ trx }) => {
      const links = await loadLinks(trx);
      const bound: { itemId: string; quantity: string }[] = [];
      let skipped = 0;
      const seen = new Set<string>();
      for (const r of rows) {
        const externalId = r.variantId ? `${r.itemId}:${r.variantId}` : r.itemId;
        const localId = links.get(`item:${externalId}`)?.local_id;
        if (!localId || seen.has(localId)) {
          skipped++;
          continue;
        }
        seen.add(localId);
        bound.push({ itemId: localId, quantity: r.quantityBase });
      }
      await bindSnapshot(trx, actor, taskId, bound);
      await recordAudit(trx, actor, {
        action: 'pos.balances',
        entityType: 'audit_task',
        entityId: taskId,
        details: { bound: bound.length, skipped, asOf },
      });
      return { bound: bound.length, skipped, asOf };
    });
    await logRun(deps, actor, 'balances', 'ok', result, null, startedAt);
    return result;
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'فشل جلب أرصدة نقطة البيع';
    await logRun(deps, actor, 'balances', 'failed', null, message, startedAt).catch(
      () => undefined,
    );
    throw err;
  }
};
