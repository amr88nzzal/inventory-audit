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
let coA: string;
let coB: string;
let adminA: string;
let adminB: string;
let readerA: string;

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
  patch: (url: string, body: object = {}) =>
    request(app).patch(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  del: (url: string) =>
    request(app).delete(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
});

type Item = {
  id: string;
  version: number;
  barcode: string;
  units: { name: string; factor: string }[];
} & Record<string, unknown>;
const mk = async (token: string, body: Record<string, unknown>): Promise<Item> => {
  const res = await as(token).post('/items', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};

const csvPost = (token: string, qs: string, csv: string, type = 'text/csv') =>
  request(app)
    .post(`/api/v1/items/import${qs}`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', type)
    .send(csv);

const itemIds = async (company: string): Promise<string[]> =>
  withTenant(t.db, { companyId: company }, async ({ trx }) =>
    (
      await trx
        .selectFrom('items')
        .select('barcode')
        .where('deleted_at', 'is', null)
        .orderBy('barcode')
        .execute()
    ).map((r) => r.barcode),
  );
const idOf = async (token: string, barcode: string): Promise<string> => {
  const res = await as(token).get(`/items?q=${encodeURIComponent(barcode)}&pageSize=100`);
  return res.body.data.find((i: { barcode: string }) => i.barcode === barcode).id as string;
};
const bulk = (token: string, body: object) => as(token).post('/items/bulk-delete', body);
const seedCsv = (prefix: string, n: number, category: string): string =>
  'barcode,name,category\n' +
  Array.from({ length: n }, (_, i) => `${prefix}${i}, صنف ${prefix}${i},${category}`).join('\n');

let deleterA: string;
beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Bulk A', 'bulk-a');
  coB = await seedCompany(t.db, 'Bulk B', 'bulk-b');
  adminA = await makeUser(coA, 'bulk-a', 'admin', null);
  adminB = await makeUser(coB, 'bulk-b', 'admin', null);
  readerA = await makeUser(coA, 'bulk-a', 'reader', [
    'inventory.item.read',
    'inventory.item.create',
  ]);
  deleterA = await makeUser(coA, 'bulk-a', 'deleter', ['inventory.item.delete']);
});
afterAll(async () => {
  await t.cleanup();
});

describe('bulk delete by ids', () => {
  it('deletes only the chosen items, skips unknown/duplicate ids, frees barcodes and alternatives', async () => {
    const a = await mk(adminA, { barcode: 'B-1', name: 'واحد' });
    const b = await mk(adminA, { barcode: 'B-2', name: 'اثنان' });
    await mk(adminA, { barcode: 'B-3', name: 'ثلاثة' });
    await as(adminA).post(`/items/${a.id}/barcodes`, { barcode: 'B-1-alt' });
    const res = await bulk(adminA, {
      ids: [a.id, b.id, a.id, '00000000-0000-7000-8000-000000000999'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ deleted: 2 });
    expect(await itemIds(coA)).toEqual(['B-3']);
    expect((await as(adminA).get(`/items/${a.id}`)).status).toBe(404);
    // مرة ثانية: لا شيء يُحذف. A second time: nothing is deleted.
    expect((await bulk(adminA, { ids: [a.id] })).body.data).toEqual({ deleted: 0 });
    // الباركود الأساسي والبديل يُعاد استعمالهما. The primary and alternative barcodes can be reused.
    expect((await as(adminA).post('/items', { barcode: 'B-1', name: 'جديد' })).status).toBe(201);
    const c = await mk(adminA, { barcode: 'B-4', name: 'أربعة' });
    expect((await as(adminA).post(`/items/${c.id}/barcodes`, { barcode: 'B-1-alt' })).status).toBe(
      201,
    );
  });

  it('the single delete also frees the alternative barcodes', async () => {
    const x = await mk(adminA, { barcode: 'S-1', name: 'منفرد' });
    await as(adminA).post(`/items/${x.id}/barcodes`, { barcode: 'S-1-alt' });
    expect((await as(adminA).del(`/items/${x.id}`)).status).toBe(200);
    const y = await mk(adminA, { barcode: 'S-2', name: 'آخر' });
    expect((await as(adminA).post(`/items/${y.id}/barcodes`, { barcode: 'S-1-alt' })).status).toBe(
      201,
    );
  });

  it("another company's ids are ignored (deleted: 0) and its items stay", async () => {
    const theirs = await mk(adminB, { barcode: 'X-1', name: 'خارجي' });
    expect((await bulk(adminA, { ids: [theirs.id] })).body.data).toEqual({ deleted: 0 });
    expect(await itemIds(coB)).toEqual(['X-1']);
  });
});

describe('bulk delete by filter', () => {
  it('deletes what matches (category, fragments), only with the exact expected count', async () => {
    expect((await csvPost(adminA, '?mode=apply', seedCsv('F', 6, 'مشروبات'))).status).toBe(200);
    expect((await csvPost(adminA, '?mode=apply', seedCsv('G', 4, 'حلويات'))).status).toBe(200);
    const before = (await itemIds(coA)).length;
    // عدد قديم: يُرفض ولا يُحذف شيء. A stale count is refused and nothing is deleted.
    const stale = await bulk(adminA, { filter: { category: 'مشروبات' }, expectedCount: 5 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('COUNT_CHANGED');
    expect(stale.body.error.details).toEqual({ actual: 6, expected: 5 });
    expect((await itemIds(coA)).length).toBe(before);
    // مقاطع الاسم بأي ترتيب. Name fragments in any order.
    const frag = await bulk(adminA, { filter: { q: 'F0 صنف' }, expectedCount: 1 });
    expect(frag.body.data).toEqual({ deleted: 1 });
    const ok = await bulk(adminA, { filter: { category: 'مشروبات' }, expectedCount: 5 });
    expect(ok.body.data).toEqual({ deleted: 5 });
    expect((await itemIds(coA)).filter((b) => b.startsWith('F'))).toEqual([]);
    expect((await itemIds(coA)).filter((b) => b.startsWith('G'))).toHaveLength(4);
  });

  it('an empty filter deletes everything of this company only (in chunks), and is audited', async () => {
    expect((await csvPost(adminA, '?mode=apply', seedCsv('H', 1200, 'كبير'))).status).toBe(200);
    const total = (await itemIds(coA)).length;
    expect(total).toBeGreaterThan(1200);
    const res = await bulk(adminA, { filter: {}, expectedCount: total });
    expect(res.body.data).toEqual({ deleted: total });
    expect(await itemIds(coA)).toEqual([]);
    expect(await itemIds(coB)).toEqual(['X-1']);
    const log = await withTenant(t.db, { companyId: coA }, ({ trx }) =>
      trx
        .selectFrom('audit_log')
        .select('details')
        .where('action', '=', 'item.bulk_delete')
        .execute(),
    );
    expect(log.length).toBeGreaterThanOrEqual(4);
    expect(log.some((l) => (l.details as { deleted?: number }).deleted === total)).toBe(true);
  }, 60_000);
});

describe('validation and permissions', () => {
  it('rejects malformed bodies (400)', async () => {
    const id = '00000000-0000-7000-8000-000000000001';
    const bad: object[] = [
      {},
      { ids: [] },
      { ids: ['x'] },
      { ids: Array.from({ length: 501 }, () => id) },
      { ids: [id], filter: {}, expectedCount: 1 },
      { ids: [id], extra: 1 },
      { filter: {} },
      { filter: {}, expectedCount: 0 },
      { filter: { companyId: id }, expectedCount: 1 },
    ];
    for (const body of bad)
      expect((await bulk(adminA, body)).status, JSON.stringify(body)).toBe(400);
  });

  it('needs inventory.item.delete (403) and a token (401)', async () => {
    const x = await mk(adminA, { barcode: 'P-1', name: 'صلاحية' });
    expect((await bulk(readerA, { ids: [x.id] })).status).toBe(403);
    expect((await bulk(deleterA, { ids: [x.id] })).status).toBe(200);
    expect(
      (
        await request(app)
          .post('/api/v1/items/bulk-delete')
          .send({ ids: [x.id] })
      ).status,
    ).toBe(401);
    void idOf;
  });
});
