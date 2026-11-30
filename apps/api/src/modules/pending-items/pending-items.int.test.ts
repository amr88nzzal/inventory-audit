import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Permission } from '@inventory/shared';
import { createApp } from '../../app';
import { withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

const PASSWORD = 'correct-horse-battery-9';
let t: TestDb;
let app: ReturnType<typeof createApp>;
let adminA: string;
let adminB: string;
let auditorA: string;
let reviewerNoItemA: string;
let linkerA: string;
let readerA: string;
let plainA: string;

const login = async (code: string, username: string): Promise<string> => {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ companyCode: code, username, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.accessToken as string;
};
const makeUser = async (
  companyId: string,
  code: string,
  username: string,
  perms: Permission[] | null,
): Promise<string> => {
  const id = await seedLoginUser(t.db, companyId, username, PASSWORD);
  await withTenant(t.db, { companyId }, async ({ trx }) => {
    if (perms === null) {
      await ensureUserRole(trx, companyId, id, await ensureAdminRole(trx, companyId, null), null);
    } else if (perms.length > 0) {
      const role = await ensureRole(
        trx,
        companyId,
        { name: `r-${username}`, description: '', permissions: perms },
        null,
      );
      await ensureUserRole(trx, companyId, id, role, null);
    }
  });
  return login(code, username);
};
const as = (token: string) => ({
  get: (url: string) => request(app).get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  post: (url: string, body: object = {}) =>
    request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
});
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const photo = async (token: string, purpose: string): Promise<string> => {
  const res = await request(app)
    .post(`/api/v1/files?purpose=${purpose}`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'image/jpeg')
    .send(JPEG);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
};
let seq = 0;
const bc = (): string => `PND-${++seq}`;
const register = async (token: string, extra: Record<string, unknown> = {}) => {
  const barcode = bc();
  const res = await as(token).post('/pending-items', {
    barcode,
    name: `مادة ${barcode}`,
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: string; barcode: string; version: number } & Record<
    string,
    unknown
  >;
};

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  const coA = await seedCompany(t.db, 'Pend A', 'pend-a');
  const coB = await seedCompany(t.db, 'Pend B', 'pend-b');
  adminA = await makeUser(coA, 'pend-a', 'admin', null);
  adminB = await makeUser(coB, 'pend-b', 'admin', null);
  auditorA = await makeUser(coA, 'pend-a', 'aud', [
    'inventory.pending_item.create',
    'inventory.pending_item.read',
    'inventory.file.upload',
    'inventory.file.read',
  ]);
  reviewerNoItemA = await makeUser(coA, 'pend-a', 'rev', [
    'inventory.pending_item.review',
    'inventory.pending_item.read',
  ]);
  linkerA = await makeUser(coA, 'pend-a', 'lnk', [
    'inventory.pending_item.review',
    'inventory.pending_item.read',
    'inventory.item.update',
    'inventory.item.read',
  ]);
  readerA = await makeUser(coA, 'pend-a', 'rd', ['inventory.pending_item.read']);
  plainA = await makeUser(coA, 'pend-a', 'plain', []);
});
afterAll(async () => {
  await t.cleanup();
});

describe('permissions', () => {
  it('each action needs its own permission; approval needs review AND item.create', async () => {
    const p = await register(auditorA);
    expect((await as(plainA).post('/pending-items', { barcode: bc(), name: 'x' })).status).toBe(
      403,
    );
    expect((await as(readerA).post('/pending-items', { barcode: bc(), name: 'x' })).status).toBe(
      403,
    );
    expect((await as(plainA).get('/pending-items')).status).toBe(403);
    expect((await as(readerA).get('/pending-items')).status).toBe(200);
    expect((await as(readerA).get(`/pending-items/${p.id}`)).status).toBe(200);
    expect((await as(auditorA).post(`/pending-items/${p.id}/approve`, { version: 1 })).status).toBe(
      403,
    );
    expect(
      (await as(auditorA).post(`/pending-items/${p.id}/reject`, { version: 1, reason: 'x' }))
        .status,
    ).toBe(403);
    // مراجع بلا صلاحية إنشاء الأصناف لا يعتمد (لكنه يرفض). A reviewer without item.create cannot approve (but can reject).
    expect(
      (await as(reviewerNoItemA).post(`/pending-items/${p.id}/approve`, { version: 1 })).status,
    ).toBe(403);
    expect(
      (
        await as(reviewerNoItemA).post(`/pending-items/${p.id}/reject`, {
          version: 1,
          reason: 'مكرر',
        })
      ).status,
    ).toBe(200);
  });
});

describe('register', () => {
  it('stores the registration with photos and the creator name', async () => {
    const prod = await photo(auditorA, 'product_photo');
    const bar = await photo(auditorA, 'barcode_photo');
    const p = await register(auditorA, {
      price: '12.50',
      note: 'على الرف الثاني',
      productPhotoId: prod,
      barcodePhotoId: bar,
    });
    expect(p).toMatchObject({
      status: 'pending',
      price: '12.5',
      note: 'على الرف الثاني',
      productPhotoId: prod,
      barcodePhotoId: bar,
      itemId: null,
      version: 1,
      createdByName: expect.any(String),
    });
  });

  it('refuses a barcode that already has an item, and one already awaiting review (409)', async () => {
    const item = await as(adminA).post('/items', { barcode: 'EXIST-1', name: 'قائم' });
    const dup = await as(auditorA).post('/pending-items', { barcode: 'EXIST-1', name: 'x' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('ITEM_EXISTS');
    expect(dup.body.error.details).toEqual({ itemId: item.body.data.id });
    const p = await register(auditorA);
    const again = await as(adminA).post('/pending-items', { barcode: p.barcode, name: 'y' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('PENDING_EXISTS');
    expect(again.body.error.details).toEqual({ pendingId: p.id });
  });

  it('validates input strictly and ignores nothing silently (400)', async () => {
    for (const body of [
      { name: 'x' },
      { barcode: 'A B', name: 'x' },
      { barcode: bc(), name: '' },
      { barcode: bc(), name: 'x', price: '-1' },
      { barcode: bc(), name: 'x', companyId: '0198f8a0-0000-7000-8000-000000000000' },
      { barcode: bc(), name: 'x', status: 'approved' },
      { barcode: bc(), name: 'x', productPhotoId: 'nope' },
    ]) {
      const res = await as(auditorA).post('/pending-items', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('a photo must exist, belong to this company and have the right purpose (422)', async () => {
    const wrong = await photo(auditorA, 'damage_photo');
    expect(
      (
        await as(auditorA).post('/pending-items', {
          barcode: bc(),
          name: 'x',
          productPhotoId: wrong,
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await as(auditorA).post('/pending-items', {
          barcode: bc(),
          name: 'x',
          barcodePhotoId: await photo(auditorA, 'product_photo'),
        })
      ).status,
    ).toBe(422);
    const ghost = '0198f8a0-0000-7000-8000-000000000001';
    expect(
      (
        await as(auditorA).post('/pending-items', {
          barcode: bc(),
          name: 'x',
          productPhotoId: ghost,
        })
      ).status,
    ).toBe(422);
    const otherCo = await photo(adminB, 'product_photo');
    const res = await as(auditorA).post('/pending-items', {
      barcode: bc(),
      name: 'x',
      productPhotoId: otherCo,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INVALID_PHOTO');
  });
});

describe('review', () => {
  it('approve creates the item with the scanned barcode in one step and records the decision', async () => {
    const p = await register(auditorA, { price: '5' });
    const res = await as(adminA).post(`/pending-items/${p.id}/approve`, {
      version: p.version,
      name: 'الاسم المصحّح',
      price: '7.25',
      category: 'مشروبات',
      supplier: 'مورّد 1',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'approved', version: 2 });
    const itemId = res.body.meta.itemId as string;
    expect(res.body.data.itemId).toBe(itemId);
    const item = await as(adminA).get(`/items/by-barcode/${p.barcode}`);
    expect(item.status).toBe(200);
    expect(item.body.data).toMatchObject({
      id: itemId,
      name: 'الاسم المصحّح',
      price: '7.25',
      category: 'مشروبات',
      supplier: 'مورّد 1',
      baseUnit: 'قطعة',
    });
  });

  it('approve keeps the registered name and price when not overridden; null clears the price', async () => {
    const p = await register(auditorA, { price: '5' });
    await as(adminA).post(`/pending-items/${p.id}/approve`, { version: 1 });
    expect((await as(adminA).get(`/items/by-barcode/${p.barcode}`)).body.data).toMatchObject({
      name: `مادة ${p.barcode}`,
      price: '5',
    });
    const q = await register(auditorA, { price: '5' });
    await as(adminA).post(`/pending-items/${q.id}/approve`, { version: 1, price: null });
    expect((await as(adminA).get(`/items/by-barcode/${q.barcode}`)).body.data.price).toBeNull();
  });

  it('a decision is final: a second approve or reject is 409 ALREADY_REVIEWED', async () => {
    const p = await register(auditorA);
    expect((await as(adminA).post(`/pending-items/${p.id}/approve`, { version: 1 })).status).toBe(
      200,
    );
    for (const [path, body] of [
      ['approve', { version: 2 }],
      ['reject', { version: 2, reason: 'x' }],
    ] as const) {
      const res = await as(adminA).post(`/pending-items/${p.id}/${path}`, body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('ALREADY_REVIEWED');
    }
  });

  it('a stale version is VERSION_CONFLICT and nothing is created', async () => {
    const p = await register(auditorA);
    const res = await as(adminA).post(`/pending-items/${p.id}/approve`, { version: 7 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('VERSION_CONFLICT');
    expect(res.body.error.details).toEqual({ currentVersion: 1 });
    expect((await as(adminA).get(`/items/by-barcode/${p.barcode}`)).status).toBe(404);
  });

  it('if the barcode got an item meanwhile, approve fails 409 and the registration stays pending', async () => {
    const p = await register(auditorA);
    await as(adminA).post('/items', { barcode: p.barcode, name: 'سبقنا' });
    const res = await as(adminA).post(`/pending-items/${p.id}/approve`, { version: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('BARCODE_TAKEN');
    expect((await as(adminA).get(`/pending-items/${p.id}`)).body.data).toMatchObject({
      status: 'pending',
      version: 1,
    });
  });

  it('reject needs a reason, is final, and frees the barcode for a new registration', async () => {
    const p = await register(auditorA);
    expect((await as(adminA).post(`/pending-items/${p.id}/reject`, { version: 1 })).status).toBe(
      400,
    );
    expect(
      (await as(adminA).post(`/pending-items/${p.id}/reject`, { version: 1, reason: '  ' })).status,
    ).toBe(400);
    const res = await as(adminA).post(`/pending-items/${p.id}/reject`, {
      version: 1,
      reason: 'منتج خارجي',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'rejected',
      reviewNote: 'منتج خارجي',
      itemId: null,
    });
    expect((await as(adminA).get(`/items/by-barcode/${p.barcode}`)).status).toBe(404);
    const again = await as(auditorA).post('/pending-items', {
      barcode: p.barcode,
      name: 'مرة ثانية',
    });
    expect(again.status).toBe(201);
  });
});

describe('list', () => {
  it('filters by status, puts pending first, and paginates', async () => {
    const co = await seedCompany(t.db, 'Pend L', 'pend-l');
    const admin = await makeUser(co, 'pend-l', 'admin', null);
    const mk = async (b: string) =>
      (await as(admin).post('/pending-items', { barcode: b, name: b })).body.data as { id: string };
    const a = await mk('L-1');
    await mk('L-2');
    await mk('L-3');
    await as(admin).post(`/pending-items/${a.id}/reject`, { version: 1, reason: 'x' });
    const all = await as(admin).get('/pending-items?pageSize=2&page=1');
    expect(all.body.meta).toMatchObject({ total: 3, totalPages: 2, pageSize: 2 });
    expect(all.body.data.map((r: { barcode: string }) => r.barcode)).toEqual(['L-2', 'L-3']);
    const page2 = await as(admin).get('/pending-items?pageSize=2&page=2');
    expect(page2.body.data.map((r: { barcode: string }) => r.barcode)).toEqual(['L-1']);
    const rej = await as(admin).get('/pending-items?status=rejected');
    expect(rej.body.meta.total).toBe(1);
    expect((await as(admin).get('/pending-items?status=bogus')).status).toBe(400);
    expect((await as(admin).get('/pending-items?pageSize=101')).status).toBe(400);
  });
});

describe('isolation', () => {
  it('another company never sees, approves or rejects a registration (404)', async () => {
    const p = await register(auditorA);
    expect((await as(adminB).get(`/pending-items/${p.id}`)).status).toBe(404);
    expect((await as(adminB).post(`/pending-items/${p.id}/approve`, { version: 1 })).status).toBe(
      404,
    );
    expect(
      (await as(adminB).post(`/pending-items/${p.id}/reject`, { version: 1, reason: 'x' })).status,
    ).toBe(404);
    const list = await as(adminB).get('/pending-items');
    expect((list.body.data as { id: string }[]).some((r) => r.id === p.id)).toBe(false);
    // الباركود نفسه مسموح في شركة أخرى. The same barcode is fine in another company.
    expect(
      (await as(adminB).post('/pending-items', { barcode: p.barcode, name: 'عندنا' })).status,
    ).toBe(201);
    expect((await as(adminA).get('/pending-items/not-a-uuid')).status).toBe(404);
  });
});

describe('link to an existing item', () => {
  const mkItem = async (token: string): Promise<string> => {
    const barcode = bc();
    const res = await as(token).post('/items', {
      barcode,
      name: `صنف ${barcode}`,
      baseUnit: 'قطعة',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data.id as string;
  };

  it('needs review AND item.update', async () => {
    const p = await register(auditorA);
    const itemId = await mkItem(adminA);
    const body = { version: p.version, itemId };
    expect((await as(auditorA).post(`/pending-items/${p.id}/link`, body)).status).toBe(403);
    expect((await as(reviewerNoItemA).post(`/pending-items/${p.id}/link`, body)).status).toBe(403);
    expect((await as(plainA).post(`/pending-items/${p.id}/link`, body)).status).toBe(403);
    expect((await as(linkerA).post(`/pending-items/${p.id}/link`, body)).status).toBe(200);
  });

  it('makes the barcode an alias of the item and closes the request as approved', async () => {
    const p = await register(auditorA);
    const itemId = await mkItem(adminA);
    const res = await as(linkerA).post(`/pending-items/${p.id}/link`, {
      version: p.version,
      itemId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'approved', itemId, version: p.version + 1 });
    const it1 = await as(adminA).get(`/items/${itemId}`);
    expect(it1.body.data.barcodes.map((b: { barcode: string }) => b.barcode)).toEqual([p.barcode]);
    expect((await as(adminA).get(`/items/by-barcode/${p.barcode}`)).body.data.id).toBe(itemId);
    // لا يُنشأ صنف جديد بهذا الباركود. No new item is created with it.
    const created = await t.db
      .selectFrom('items')
      .select('id')
      .where('barcode', '=', p.barcode)
      .execute();
    expect(created).toEqual([]);
  });

  it('is final, version-checked, and validates the item', async () => {
    const p = await register(auditorA);
    const itemId = await mkItem(adminA);
    const url = `/pending-items/${p.id}/link`;
    const stale = await as(linkerA).post(url, { version: p.version + 5, itemId });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect((await as(linkerA).post(url, { version: p.version, itemId: 'nope' })).status).toBe(400);
    expect(
      (
        await as(linkerA).post(url, {
          version: p.version,
          itemId: '00000000-0000-4000-8000-000000000000',
        })
      ).status,
    ).toBe(404);
    expect((await as(linkerA).post(url, { version: p.version, itemId })).status).toBe(200);
    const again = await as(linkerA).post(url, { version: p.version + 1, itemId });
    expect([again.status, again.body.error.code]).toEqual([409, 'ALREADY_REVIEWED']);
  });

  it('a failed link changes nothing (the request stays pending)', async () => {
    const p = await register(auditorA);
    const taken = await mkItem(adminA);
    const takenBarcode = (await as(adminA).get(`/items/${taken}`)).body.data.barcode as string;
    // باركود الطلب صار صنفاً بعد التسجيل. The request barcode became an item after registration.
    await t.db.updateTable('items').set({ barcode: p.barcode }).where('id', '=', taken).execute();
    const target = await mkItem(adminA);
    const res = await as(linkerA).post(`/pending-items/${p.id}/link`, {
      version: p.version,
      itemId: target,
    });
    expect([res.status, res.body.error.code]).toEqual([409, 'BARCODE_TAKEN']);
    const row = await as(readerA).get(`/pending-items/${p.id}`);
    expect(row.body.data).toMatchObject({ status: 'pending', itemId: null, version: p.version });
    expect(takenBarcode).not.toBe(p.barcode);
  });

  it('registering a barcode that is already an alias is refused (ITEM_EXISTS)', async () => {
    const itemId = await mkItem(adminA);
    const alias = bc();
    expect((await as(adminA).post(`/items/${itemId}/barcodes`, { barcode: alias })).status).toBe(
      201,
    );
    const res = await as(auditorA).post('/pending-items', { barcode: alias, name: 'x' });
    expect([res.status, res.body.error.code]).toEqual([409, 'ITEM_EXISTS']);
  });

  it('does not cross companies', async () => {
    const p = await register(auditorA);
    const foreignItem = await mkItem(adminB);
    const res = await as(linkerA).post(`/pending-items/${p.id}/link`, {
      version: p.version,
      itemId: foreignItem,
    });
    expect(res.status).toBe(404);
    expect(
      (await as(adminB).post(`/pending-items/${p.id}/link`, { version: 1, itemId: foreignItem }))
        .status,
    ).toBe(404);
  });
});
