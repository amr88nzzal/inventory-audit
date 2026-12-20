import {
  DEMO_ACCOUNTS,
  DEMO_COMPANY_CODE,
  DEMO_COMPANY_NAME,
  DEMO_ITEMS,
  DEMO_PASSWORD,
  DEMO_TASK,
  DEMO_ROLES,
  DEMO_WAREHOUSES,
  normalizeSearch,
} from '@inventory/shared';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { newId, withPlatform, withTenant } from '../../db';
import type { Database } from '../../db';
import { hashPassword, verifyPassword } from '../auth';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

export interface DemoDeps {
  db: Kysely<Database>;
  /** تكلفة تجزئة كلمة المرور (config.passwordHashLogN). Password hash cost. */
  logN: number;
}

export interface DemoResult {
  companyId: string;
  companyCode: string;
  createdCompany: boolean;
  usernames: string[];
}

// يجد الشركة التجريبية الحية أو ينشئها. بدور المنصة، وسياساته تقصر الكتابة على is_demo.
// Finds the live demo company or creates it. Runs as the platform role, whose policies confine writes to is_demo.
const ensureDemoCompany = (db: Kysely<Database>): Promise<{ id: string; created: boolean }> =>
  withPlatform(db, async (trx) => {
    const existing = await trx
      .selectFrom('companies')
      .select('id')
      .where('code', '=', DEMO_COMPANY_CODE)
      .where('is_demo', '=', true)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (existing) return { id: existing.id, created: false };
    const id = newId();
    await trx
      .insertInto('companies')
      .values({
        id,
        name: DEMO_COMPANY_NAME,
        code: DEMO_COMPANY_CODE,
        is_demo: true,
        created_by: null,
        updated_by: null,
        deleted_at: null,
      })
      .execute();
    return { id, created: true };
  });

type Trx = Parameters<Parameters<typeof withTenant>[2]>[0]['trx'];

// طبقة المرحلة 2: المستودعات والمواقع بالرمز (آمنة للإعادة: لا تكرار ولا تعديل لما عدّله المستخدم).
// Phase 2 layer: warehouses and locations by code (repeat-safe: no duplicates, and user edits are kept).
const seedWarehouses = async (trx: Trx, companyId: string): Promise<Map<string, string>> => {
  const ids = new Map<string, string>();
  for (const w of DEMO_WAREHOUSES) {
    const found = await trx
      .selectFrom('warehouses')
      .select('id')
      .where(sql<boolean>`lower(code) = ${w.code.toLowerCase()}`)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    const id = found?.id ?? newId();
    ids.set(w.code, id);
    if (!found) {
      await trx
        .insertInto('warehouses')
        .values({
          id,
          company_id: companyId,
          code: w.code,
          name: w.name,
          search_text: normalizeSearch(`${w.code} ${w.name}`),
          created_by: null,
          updated_by: null,
          deleted_at: null,
        })
        .execute();
    }
    for (const l of w.locations) {
      await trx
        .insertInto('locations')
        .values({
          id: newId(),
          company_id: companyId,
          warehouse_id: id,
          code: l.code,
          name: l.name,
          created_by: null,
          updated_by: null,
          deleted_at: null,
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  }
  return ids;
};

// طبقة المرحلة 2ب: الأصناف بالباركود (آمنة للإعادة: الصنف الموجود يبقى كما عدّله المستخدم).
// Phase 2b layer: items by barcode (repeat-safe: an existing item stays as the user edited it).
const seedItems = async (trx: Trx, companyId: string): Promise<void> => {
  for (const i of DEMO_ITEMS) {
    const found = await trx
      .selectFrom('items')
      .select(['id', 'sku', 'account_no', 'source', 'import_hidden'])
      .where('barcode', '=', i.barcode)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    const id = found?.id ?? newId();
    if (!found) {
      await trx
        .insertInto('items')
        .values({
          id,
          company_id: companyId,
          barcode: i.barcode,
          sku: i.sku ?? null,
          name: i.name,
          search_text: normalizeSearch(
            `${i.barcode} ${i.sku ?? ''} ${i.name} ${i.category} ${i.supplier} ${i.accountNo ?? ''}`,
          ),
          price: i.price,
          supplier: i.supplier,
          category: i.category,
          account_no: i.accountNo ?? null,
          base_unit: i.baseUnit ?? 'قطعة',
          tolerance_pct: null,
          source: i.importHidden ? 'import' : 'manual',
          import_hidden: i.importHidden ?? false,
          last_imported_at: i.importHidden ? new Date() : null,
          created_by: null,
          updated_by: null,
          deleted_at: null,
        })
        .execute();
    } else {
      // إكمال طبقة تجريبية جديدة على شركة قائمة دون دهس تعديلات المستخدم: الحقول الفارغة فقط،
      // عدا علامة الإخفاء التجريبية المقصودة لهذا الصنف بعينه.
      // Complete a newer demo layer on an existing company without overwriting user edits: blank
      // fields only, except this item's deliberate demo import-hidden flag.
      const patch: Record<string, unknown> = {};
      if (!found.sku && i.sku) patch['sku'] = i.sku;
      if (!found.account_no && i.accountNo) patch['account_no'] = i.accountNo;
      if (i.importHidden && (!found.import_hidden || found.source !== 'import')) {
        patch['source'] = 'import';
        patch['import_hidden'] = true;
        patch['last_imported_at'] = new Date();
      }
      if (Object.keys(patch).length > 0)
        await trx.updateTable('items').set(patch).where('id', '=', id).execute();
    }
    for (const u of i.units ?? []) {
      const unit = await trx
        .selectFrom('item_units')
        .select(['id', 'barcode'])
        .where('item_id', '=', id)
        .where(sql<boolean>`lower(name) = ${u.name.toLowerCase()}`)
        .executeTakeFirst();
      if (!unit) {
        await trx
          .insertInto('item_units')
          .values({
            id: newId(),
            company_id: companyId,
            item_id: id,
            name: u.name,
            factor: u.factor,
            barcode: u.barcode ?? null,
            created_by: null,
          })
          .execute();
      } else if (!unit.barcode && u.barcode) {
        await trx
          .updateTable('item_units')
          .set({ barcode: u.barcode })
          .where('id', '=', unit.id)
          .execute();
      }
    }
  }
};

// يضبط نطاق مستخدم تجريبي (فارغ = كل المستودعات). Sets a demo user's scope (empty = every warehouse).
const setScope = async (
  trx: Trx,
  companyId: string,
  userId: string,
  warehouseIds: string[],
): Promise<void> => {
  await trx.deleteFrom('user_warehouses').where('user_id', '=', userId).execute();
  if (warehouseIds.length > 0) {
    await trx
      .insertInto('user_warehouses')
      .values(
        warehouseIds.map((warehouse_id) => ({
          user_id: userId,
          warehouse_id,
          company_id: companyId,
          created_by: null,
        })),
      )
      .execute();
  }
};

// بذر آمن للإعادة، طبقة لكل مرحلة: كل مرحلة جديدة تضيف طبقتها هنا دون كسر ما سبق.
// Repeat-safe seeding, one layer per phase: each new phase adds its layer here without breaking earlier ones.
// مهمة تجريبية واحدة (لا تُكرَّر عند إعادة البذر). One demo task (not duplicated when re-seeding).
const seedTask = async (
  trx: Trx,
  companyId: string,
  warehouseId: string,
  assigneeId: string,
): Promise<void> => {
  const exists = await trx
    .selectFrom('audit_tasks')
    .select(['id', 'balances_count', 'status'])
    .where('title', '=', DEMO_TASK.title)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  let id = exists?.id;
  if (!id) {
    const counter = await trx
      .insertInto('audit_task_counters')
      .values({ company_id: companyId, last_no: 1 })
      .onConflict((oc) =>
        oc
          .column('company_id')
          .doUpdateSet({ last_no: sql<number>`audit_task_counters.last_no + 1` }),
      )
      .returning('last_no')
      .executeTakeFirstOrThrow();
    id = newId();
    await trx
      .insertInto('audit_tasks')
      .values({
        id,
        company_id: companyId,
        task_no: counter.last_no,
        title: DEMO_TASK.title,
        warehouse_id: warehouseId,
        created_by: null,
        updated_by: null,
      })
      .execute();
    await trx
      .insertInto('audit_task_assignees')
      .values({ task_id: id, user_id: assigneeId, company_id: companyId, created_by: null })
      .execute();
  }
  // اللقطة التجريبية تُضاف مرة وللمسودة فقط (لا نمسّ مهمة بدأت). The demo snapshot is added once and only to a draft.
  if (!exists || (exists.balances_count === 0 && exists.status === 'draft')) {
    const items = await trx
      .selectFrom('items')
      .select(['id', 'barcode'])
      .where(
        'barcode',
        'in',
        DEMO_ITEMS.slice(0, DEMO_TASK.balances.length).map((i) => i.barcode),
      )
      .where('deleted_at', 'is', null)
      .execute();
    const byBarcode = new Map(items.map((i) => [i.barcode, i.id]));
    const rows = DEMO_ITEMS.slice(0, DEMO_TASK.balances.length).flatMap((it, n) => {
      const itemId = byBarcode.get(it.barcode);
      return itemId
        ? [
            {
              task_id: id,
              item_id: itemId,
              company_id: companyId,
              quantity: DEMO_TASK.balances[n]!,
            },
          ]
        : [];
    });
    if (rows.length > 0) {
      await trx.insertInto('audit_task_balances').values(rows).execute();
      await trx
        .updateTable('audit_tasks')
        .set({ balances_count: rows.length, balances_uploaded_at: new Date() })
        .where('id', '=', id)
        .execute();
    }
  }
};

export const seedDemo = async (deps: DemoDeps): Promise<DemoResult> => {
  const company = await ensureDemoCompany(deps.db);
  // التجزئة والتحقق خارج المعاملة (ثقيلان). حسابات demo معلنة بكلمة موثقة واحدة، فإعادة
  // البذر تزامن كلمة أي حساب قائم لا تطابق الموثقة (شركة بُذرت بكلمة أقدم أو غُيّرت كلمتها)،
  // وإلا فشل دخول سير العمل بـ401 رغم نجاح البذر ظاهريًا. لا يمسّ هذا إلا حسابات الشركة
  // التجريبية المعروفة بأسمائها.
  // Hashing and verification happen outside the transaction (both are slow). The demo
  // accounts are published with one documented password, so re-seeding syncs any existing
  // account whose password differs (seeded under an older password, or changed since);
  // otherwise the workflow sign-in fails with 401 despite an apparently successful seed.
  // Only the known accounts of the demo company are touched.
  const existingUsers = await withTenant(deps.db, { companyId: company.id }, ({ trx }) =>
    trx
      .selectFrom('users')
      .select(['username', 'password_hash'])
      .where('deleted_at', 'is', null)
      .execute(),
  );
  const existingHash = new Map(
    existingUsers.map((r) => [r.username.toLowerCase(), r.password_hash]),
  );
  const hashes = new Map<string, string>();
  for (const a of DEMO_ACCOUNTS) {
    const stored = existingHash.get(a.username.toLowerCase());
    if (!stored || !(await verifyPassword(DEMO_PASSWORD, stored))) {
      hashes.set(a.username, await hashPassword(DEMO_PASSWORD, deps.logN));
    }
  }

  await withTenant(deps.db, { companyId: company.id }, async ({ trx, companyId }) => {
    const adminRoleId = await ensureAdminRole(trx, companyId, null);
    const roleIds = new Map<string, string>();
    for (const r of DEMO_ROLES) roleIds.set(r.name, await ensureRole(trx, companyId, r, null));

    const warehouseIds = await seedWarehouses(trx, companyId);
    await seedItems(trx, companyId);

    const userIds = new Map<string, string>();
    for (const a of DEMO_ACCOUNTS) {
      const existing = await trx
        .selectFrom('users')
        .select('id')
        .where(sql<boolean>`lower(username) = ${a.username.toLowerCase()}`)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      let userId = existing?.id;
      if (!userId) {
        userId = newId();
        await trx
          .insertInto('users')
          .values({
            id: userId,
            company_id: companyId,
            username: a.username,
            display_name: a.displayName,
            active: true,
            password_hash: hashes.get(a.username)!,
            must_change_password: a.mustChangePassword === true,
            password_changed_at: null,
            locked_until: null,
            last_login_at: null,
            created_by: null,
            updated_by: null,
            deleted_at: null,
          })
          .execute();
      } else if (hashes.has(a.username)) {
        // مزامنة كلمة الحساب التجريبي القائم إلى الموثقة، مع فك أي قفل من محاولات فاشلة
        // وإعادة علم «تغيير الكلمة» كما في المواصفة (newhire مؤقتة دائمًا بعد البذر).
        // Sync an existing demo account to the documented password, clearing any lockout
        // from failed attempts and restoring the must-change flag as specified.
        await trx
          .updateTable('users')
          .set({
            password_hash: hashes.get(a.username)!,
            must_change_password: a.mustChangePassword === true,
            password_changed_at: null,
            failed_login_count: 0,
            locked_until: null,
            active: true,
          })
          .where('id', '=', userId)
          .execute();
      }
      userIds.set(a.username, userId);
      const roleId = a.role === null ? adminRoleId : roleIds.get(a.role)!;
      await ensureUserRole(trx, companyId, userId, roleId, null);
      await setScope(
        trx,
        companyId,
        userId,
        (a.warehouses ?? []).map((c) => warehouseIds.get(c)!),
      );
    }
    await seedTask(
      trx,
      companyId,
      warehouseIds.get(DEMO_TASK.warehouse)!,
      userIds.get(DEMO_TASK.assignee)!,
    );
  });

  return {
    companyId: company.id,
    companyCode: DEMO_COMPANY_CODE,
    createdCompany: company.created,
    usernames: DEMO_ACCOUNTS.map((a) => a.username),
  };
};

// يُخرج الشركة التجريبية الحالية من الخدمة (حذف ناعم وتغيير رمزها) ثم يبذر نسخة نظيفة.
// لا يمسّ إلا is_demo (السياسة تفرضه)، وتبقى النسخ القديمة محذوفة ناعماً (تراكم مقبول).
// Retires the current demo company (soft delete + rename its code) and seeds a clean one.
// Only is_demo rows can be touched (enforced by policy); old copies stay soft-deleted (accumulation accepted).
export const resetDemo = async (deps: DemoDeps): Promise<DemoResult> => {
  await withPlatform(deps.db, async (trx) => {
    const stamp = Date.now().toString(36);
    await trx
      .updateTable('companies')
      .set({ code: `${DEMO_COMPANY_CODE}-old-${stamp}`, deleted_at: new Date() })
      .where('code', '=', DEMO_COMPANY_CODE)
      .where('is_demo', '=', true)
      .where('deleted_at', 'is', null)
      .execute();
  });
  return seedDemo(deps);
};
