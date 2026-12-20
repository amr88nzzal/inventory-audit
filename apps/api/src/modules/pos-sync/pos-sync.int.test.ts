import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { newId, withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureUserRole } from '../rbac';

// مزامنة نقطة البيع ضد خادم وهمي يطابق العقد (docs/pos-integration-orcastra-ar.md):
// إعداد مشفّر، معاينة، تطبيق بلا مضاعفة عند الإعادة، تعارض باركود، أرصدة مهمة
// مسودة، وعزل شركة. لا اتصال فعلياً بـOrcastra قبل تجهيز نقاط التكامل فيه.
// POS sync against a fake server matching the contract: encrypted settings,
// preview, apply without duplication on re-run, barcode conflict, draft-task
// balances, company isolation. No real Orcastra call until its endpoints exist.

const PASSWORD = 'correct-horse-battery-9';
const API_KEY = 'pos-test-key-9876';
let t: TestDb;
let app: ReturnType<typeof createApp>;
let companyA: string;
let adminA: string;
let adminB: string;
let userA: string;

const catalog: Record<string, unknown[]> = {
  warehouses: [
    {
      id: 'wh-1',
      code: 'MAIN',
      nameAr: 'المستودع الرئيسي',
      nameEn: 'Main',
      branchId: 'br-1',
      branchCode: 'AMM',
      isDefault: true,
      isActive: true,
      updatedAt: null,
      revision: 1,
      deletedAt: null,
    },
  ],
  units: [
    {
      id: 'u-piece',
      nameAr: 'قطعة',
      nameEn: 'Piece',
      code: 'PC',
      allowsFraction: false,
      updatedAt: null,
      revision: 1,
      deletedAt: null,
    },
    {
      id: 'u-carton',
      nameAr: 'كرتونة',
      nameEn: 'Carton',
      code: null,
      allowsFraction: false,
      updatedAt: null,
      revision: 1,
      deletedAt: null,
    },
    {
      id: 'u-box',
      nameAr: 'صندوق',
      nameEn: 'Box',
      code: null,
      allowsFraction: false,
      updatedAt: null,
      revision: 1,
      deletedAt: null,
    },
  ],
  categories: [
    {
      id: 'cat-1',
      parentId: null,
      code: 'DAIRY',
      nameAr: 'ألبان',
      nameEn: 'Dairy',
      isActive: true,
      updatedAt: null,
      revision: 1,
      deletedAt: null,
    },
  ],
  suppliers: [
    {
      id: 'sup-1',
      code: 'S1',
      nameAr: 'شركة الألبان',
      nameEn: null,
      isActive: true,
      updatedAt: null,
      revision: 1,
      deletedAt: null,
    },
  ],
  items: [
    {
      id: 'item-1',
      code: 'MILK-1L',
      nameAr: 'حليب 1 لتر',
      nameEn: 'Milk 1L',
      groupId: 'cat-1',
      supplierId: 'sup-1',
      nature: 'trade',
      isActive: true,
      baseUnitId: 'u-piece',
      units: [
        { unitId: 'u-piece', factor: '1', price: '0.95' },
        { unitId: 'u-carton', factor: '12', price: '10.8' },
        { unitId: 'u-box', factor: '24', price: null },
      ],
      barcodes: [
        { barcode: '6281000000011', unitId: 'u-piece', variantId: null },
        { barcode: '6281000000028', unitId: 'u-piece', variantId: null },
        { barcode: '6281000000035', unitId: 'u-carton', variantId: null },
        { barcode: '6281000000042', unitId: 'u-box', variantId: null },
      ],
      variants: [],
      updatedAt: null,
      revision: 1,
      deletedAt: null,
    },
    {
      // باركوده يتصادم مع صنف محلي قائم غير مربوط: يُبلَّغ ويُتخطى وحده.
      // Its barcode collides with an existing unlinked local item: reported, skipped alone.
      id: 'item-2',
      code: 'CLASH',
      nameAr: 'متعارض',
      nameEn: null,
      groupId: null,
      supplierId: null,
      nature: 'trade',
      isActive: true,
      baseUnitId: 'u-piece',
      units: [{ unitId: 'u-piece', factor: '1', price: null }],
      barcodes: [{ barcode: '9990001112223', unitId: 'u-piece', variantId: null }],
      variants: [],
      updatedAt: null,
      revision: 1,
      deletedAt: null,
    },
  ],
};

const fakePos = (async (url: string, init?: RequestInit) => {
  const key = new Headers(init?.headers).get('X-Api-Key');
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (key !== API_KEY) return json({ error: { code: 'UNAUTHORIZED', message: 'bad key' } }, 401);
  const path = new URL(String(url)).pathname.replace('/api/v1/integration', '');
  if (path === '/ping')
    return json({
      data: {
        tenant: { id: 'ten-1', slug: 'demo-shop', name: 'متجر تجريبي' },
        branch: null,
        apiVersion: 1,
        serverTime: '2026-12-21T00:00:00.000Z',
      },
      meta: {},
    });
  if (path === '/balances')
    return json({
      data: [
        { itemId: 'item-1', variantId: null, quantityBase: '89' },
        { itemId: 'item-unknown', variantId: null, quantityBase: '5' },
      ],
      meta: { nextCursor: null, asOf: '2026-12-21T08:30:00.000Z' },
    });
  const rows = catalog[path.slice(1)];
  if (rows) return json({ data: rows, meta: { nextCursor: null } });
  return json({ error: { code: 'NOT_FOUND', message: 'nope' } }, 404);
}) as typeof fetch;

const login = async (code: string, username: string): Promise<string> => {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ companyCode: code, username, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.accessToken as string;
};
const as = (token: string) => ({
  get: (url: string) => request(app).get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  put: (url: string, body: object) =>
    request(app).put(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  post: (url: string, body: object = {}) =>
    request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
});

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig(), posFetch: fakePos });
  companyA = await seedCompany(t.db, 'شركة أ', 'pos-a');
  const companyB = await seedCompany(t.db, 'شركة ب', 'pos-b');
  userA = await seedLoginUser(t.db, companyA, 'admin-a', PASSWORD);
  const userB = await seedLoginUser(t.db, companyB, 'admin-b', PASSWORD);
  for (const [companyId, userId] of [
    [companyA, userA],
    [companyB, userB],
  ] as const)
    await withTenant(t.db, { companyId }, async ({ trx }) => {
      await ensureUserRole(
        trx,
        companyId,
        userId,
        await ensureAdminRole(trx, companyId, null),
        null,
      );
    });
  adminA = await login('pos-a', 'admin-a');
  adminB = await login('pos-b', 'admin-b');
  // صنف محلي قائم بباركود سيتصادم مع item-2.
  await t.db
    .insertInto('items')
    .values({
      id: newId(),
      company_id: companyA,
      barcode: '9990001112223',
      sku: 'LOCAL-1',
      name: 'محلي',
      search_text: 'محلي',
      base_unit: 'قطعة',
      created_by: userA,
      updated_by: userA,
      deleted_at: null,
    })
    .execute();
});
afterAll(async () => {
  await t.cleanup();
});

describe('POS sync (Orcastra contract, fake server)', () => {
  it('saves the key encrypted, never returns it, and tests the connection', async () => {
    const saved = await as(adminA).put('/pos-sync/connection', {
      baseUrl: 'https://pos.example.com',
      apiKey: API_KEY,
      enabled: true,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      configured: true,
      hasApiKey: true,
      apiKeyHint: '9876',
    });
    expect(JSON.stringify(saved.body)).not.toContain(API_KEY);
    const row = await t.db.selectFrom('pos_connections').selectAll().executeTakeFirstOrThrow();
    expect(row.api_key_enc).not.toContain(API_KEY);

    const test = await as(adminA).post('/pos-sync/test');
    expect(test.status).toBe(200);
    expect(test.body.data.tenantName).toBe('متجر تجريبي');
  });

  it('previews, applies once, and re-applying duplicates nothing', async () => {
    const preview = await as(adminA).post('/pos-sync/preview');
    expect(preview.status).toBe(200);
    expect(preview.body.data.warehouses.created).toBe(1);
    expect(preview.body.data.items.created).toBe(1);
    expect(preview.body.data.conflicts).toHaveLength(1);
    expect(preview.body.data.conflicts[0].itemCode).toBe('CLASH');

    const applied = await as(adminA).post('/pos-sync/apply');
    expect(applied.status).toBe(200);
    expect(applied.body.data.items.created).toBe(1);

    const items = await as(adminA).get('/items?q=MILK-1L');
    expect(items.body.data).toHaveLength(1);
    const milk = items.body.data[0];
    expect(milk).toMatchObject({
      barcode: '6281000000011',
      sku: 'MILK-1L',
      category: 'ألبان',
      supplier: 'شركة الألبان',
      baseUnit: 'قطعة',
      source: 'pos',
    });
    expect(milk.barcodes.map((b: { barcode: string }) => b.barcode)).toEqual(['6281000000028']);
    expect(
      milk.units.map((u: { name: string; factor: string; barcode: string }) => [
        u.name,
        u.factor,
        u.barcode,
      ]),
    ).toEqual([
      ['كرتونة', '12', '6281000000035'],
      ['صندوق', '24', '6281000000042'],
    ]);
    expect(milk.units.every((u: { templateId: string | null }) => u.templateId)).toBe(true);

    const templates = await as(adminA).get('/unit-templates');
    expect(templates.body.data.map((x: { name: string }) => x.name).sort()).toEqual([
      'صندوق',
      'كرتونة',
    ]);

    const again = await as(adminA).post('/pos-sync/apply');
    expect(again.status).toBe(200);
    expect(again.body.data.items).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    const all = await t.db
      .selectFrom('items')
      .select('id')
      .where('company_id', '=', companyA)
      .where('deleted_at', 'is', null)
      .execute();
    expect(all).toHaveLength(2); // الحليب والمحلي فقط، بلا مضاعفة ولا حذف
  });

  it('binds POS balances to a draft task and reports unlinked items', async () => {
    const warehouses = await as(adminA).get('/warehouses');
    const warehouseId = warehouses.body.data[0].id as string;
    const taskId = newId();
    await t.db
      .insertInto('audit_tasks')
      .values({
        id: taskId,
        company_id: companyA,
        task_no: 1,
        title: 'جرد من نقطة البيع',
        warehouse_id: warehouseId,
        created_by: userA,
        updated_by: userA,
        deleted_at: null,
      })
      .execute();
    const res = await as(adminA).post(`/pos-sync/tasks/${taskId}/balances`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ bound: 1, skipped: 1, asOf: '2026-12-21T08:30:00.000Z' });
    const balances = await t.db
      .selectFrom('audit_task_balances')
      .selectAll()
      .where('task_id', '=', taskId)
      .execute();
    expect(balances).toHaveLength(1);
    expect(Number(balances[0]!.quantity)).toBe(89);
  });

  it('isolates companies and logs a wrong key in Arabic', async () => {
    const other = await as(adminB).get('/pos-sync/connection');
    expect(other.body.data.configured).toBe(false);

    await as(adminA).put('/pos-sync/connection', {
      baseUrl: 'https://pos.example.com',
      apiKey: 'wrong-key-0000',
      enabled: true,
    });
    const failed = await as(adminA).post('/pos-sync/test');
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe('POS_UNAUTHORIZED');
    const runs = await as(adminA).get('/pos-sync/runs');
    expect(runs.body.data[0]).toMatchObject({ kind: 'test', status: 'failed' });
    expect(runs.body.data[0].error).toContain('مفتاح');
  });
});
