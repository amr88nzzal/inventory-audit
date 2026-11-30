import { sql } from 'kysely';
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
let editorA: string;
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
  del: (url: string) =>
    request(app).delete(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
});
let seq = 0;
const bc = (): string => `AL-${++seq}`;
const mkItem = async (token: string, barcode = bc()) => {
  const res = await as(token).post('/items', { barcode, name: `صنف ${barcode}`, baseUnit: 'قطعة' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as {
    id: string;
    barcode: string;
    barcodes: { id: string; barcode: string }[];
  };
};

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  const coA = await seedCompany(t.db, 'Alias A', 'alias-a');
  const coB = await seedCompany(t.db, 'Alias B', 'alias-b');
  adminA = await makeUser(coA, 'alias-a', 'admin', null);
  adminB = await makeUser(coB, 'alias-b', 'admin', null);
  editorA = await makeUser(coA, 'alias-a', 'ed', ['inventory.item.read', 'inventory.item.update']);
  readerA = await makeUser(coA, 'alias-a', 'rd', ['inventory.item.read']);
  plainA = await makeUser(coA, 'alias-a', 'plain', []);
});
afterAll(async () => {
  await t.cleanup();
});

describe('alternative barcodes', () => {
  it('adds an alias that shows in the item and in the exact lookup', async () => {
    const it1 = await mkItem(adminA);
    const alias = bc();
    const res = await as(editorA).post(`/items/${it1.id}/barcodes`, { barcode: alias });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.barcodes).toEqual([{ id: expect.any(String), barcode: alias }]);
    expect((await as(readerA).get(`/items/${it1.id}`)).body.data.barcodes).toHaveLength(1);
    const byAlias = await as(readerA).get(`/items/by-barcode/${alias}`);
    expect(byAlias.status).toBe(200);
    expect(byAlias.body.data.id).toBe(it1.id);
    expect((await as(readerA).get(`/items/by-barcode/NOPE-1`)).status).toBe(404);
  });

  it('needs item.update (403 for a reader or nobody), validates the barcode, and 404s a missing item', async () => {
    const it1 = await mkItem(adminA);
    const url = `/items/${it1.id}/barcodes`;
    expect((await as(readerA).post(url, { barcode: bc() })).status).toBe(403);
    expect((await as(plainA).post(url, { barcode: bc() })).status).toBe(403);
    expect((await as(editorA).post(url, { barcode: 'has space' })).status).toBe(400);
    expect((await as(editorA).post(url, { barcode: bc(), extra: 1 })).status).toBe(400);
    expect(
      (
        await as(editorA).post('/items/00000000-0000-4000-8000-000000000000/barcodes', {
          barcode: bc(),
        })
      ).status,
    ).toBe(404);
  });

  it('a barcode is unique across items AND aliases', async () => {
    const a = await mkItem(adminA);
    const b = await mkItem(adminA);
    const alias = bc();
    await as(editorA).post(`/items/${a.id}/barcodes`, { barcode: alias });
    const clash = async (r: Promise<{ status: number; body: { error?: { code: string } } }>) => {
      const x = await r;
      expect([x.status, x.body.error?.code]).toEqual([409, 'BARCODE_TAKEN']);
    };
    // بديل يطابق باركود صنف، أو بديلاً آخر. An alias equal to an item barcode, or to another alias.
    await clash(as(editorA).post(`/items/${b.id}/barcodes`, { barcode: a.barcode }));
    await clash(as(editorA).post(`/items/${b.id}/barcodes`, { barcode: alias }));
    // صنف جديد أو تعديل باركود صنف إلى باركود بديل. A new item, or an edit, onto an alias barcode.
    await clash(as(adminA).post('/items', { barcode: alias, name: 'مكرر', baseUnit: 'قطعة' }));
    const patch = await request(app)
      .patch(`/api/v1/items/${b.id}`)
      .set('Authorization', `Bearer ${adminA}`)
      .send({ version: 1, barcode: alias });
    expect([patch.status, patch.body.error.code]).toEqual([409, 'BARCODE_TAKEN']);
    // تعديل باركود صنف إلى باركوده نفسه مقبول. An item may keep its own barcode.
    const same = await request(app)
      .patch(`/api/v1/items/${b.id}`)
      .set('Authorization', `Bearer ${adminA}`)
      .send({ version: 1, barcode: b.barcode, name: 'اسم جديد' });
    expect(same.status, JSON.stringify(same.body)).toBe(200);
  });

  it('removing an alias frees the barcode and stops the lookup', async () => {
    const a = await mkItem(adminA);
    const alias = bc();
    const added = await as(editorA).post(`/items/${a.id}/barcodes`, { barcode: alias });
    const aliasId = added.body.data.barcodes[0].id as string;
    expect((await as(readerA).del(`/items/${a.id}/barcodes/${aliasId}`)).status).toBe(403);
    const del = await as(editorA).del(`/items/${a.id}/barcodes/${aliasId}`);
    expect(del.status).toBe(200);
    expect(del.body.data.barcodes).toEqual([]);
    expect((await as(readerA).get(`/items/by-barcode/${alias}`)).status).toBe(404);
    expect((await as(editorA).del(`/items/${a.id}/barcodes/${aliasId}`)).status).toBe(404);
    expect(
      (await as(adminA).post('/items', { barcode: alias, name: 'x', baseUnit: 'قطعة' })).status,
    ).toBe(201);
  });

  it('an alias cannot be removed through another item', async () => {
    const a = await mkItem(adminA);
    const b = await mkItem(adminA);
    const added = await as(editorA).post(`/items/${a.id}/barcodes`, { barcode: bc() });
    const aliasId = added.body.data.barcodes[0].id as string;
    expect((await as(editorA).del(`/items/${b.id}/barcodes/${aliasId}`)).status).toBe(404);
    expect((await as(readerA).get(`/items/${a.id}`)).body.data.barcodes).toHaveLength(1);
  });

  it('is isolated between companies: no cross reads, writes, or clashes', async () => {
    const a = await mkItem(adminA);
    const alias = bc();
    await as(editorA).post(`/items/${a.id}/barcodes`, { barcode: alias });
    expect((await as(adminB).post(`/items/${a.id}/barcodes`, { barcode: bc() })).status).toBe(404);
    expect((await as(adminB).get(`/items/by-barcode/${alias}`)).status).toBe(404);
    // الشركة الأخرى تستعمل الباركود نفسه بحرية. The other company may use the same barcode freely.
    const other = await as(adminB).post('/items', { barcode: alias, name: 'ب', baseUnit: 'قطعة' });
    expect(other.status).toBe(201);
    expect(
      (await as(adminB).post(`/items/${other.body.data.id}/barcodes`, { barcode: a.barcode }))
        .status,
    ).toBe(201);
  });

  it('the grants allow only select/insert/update (an alias is never hard-deleted)', async () => {
    await expect(
      t.db.transaction().execute(async (trx) => {
        await sql`SET LOCAL ROLE inventory_app`.execute(trx);
        await sql`DELETE FROM item_barcodes`.execute(trx);
      }),
    ).rejects.toThrow(/permission denied/);
  });

  it("an import row cannot take another item's alias, but the rest still imports", async () => {
    const a = await mkItem(adminA);
    const alias = bc();
    await as(editorA).post(`/items/${a.id}/barcodes`, { barcode: alias });
    const fresh = bc();
    const csv = `barcode,name\n${alias},مسروق\n${fresh},جديد\n`;
    const imp = await request(app)
      .post('/api/v1/items/import?mode=apply&skipInvalid=true')
      .set('Authorization', `Bearer ${adminA}`)
      .set('Content-Type', 'text/csv')
      .send(csv);
    expect(imp.status, JSON.stringify(imp.body)).toBe(200);
    expect(imp.body.data).toMatchObject({ created: 1, errorsTotal: 1 });
    expect(imp.body.data.errors[0]).toMatchObject({ code: 'BARCODE_TAKEN', field: 'barcode' });
  });
});
