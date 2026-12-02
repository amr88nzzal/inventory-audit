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
): Promise<{ token: string; id: string }> => {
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
  return { token: await login(code, username), id };
};

const as = (token: string) => ({
  get: (url: string) => request(app).get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  put: (url: string, body: object = {}) =>
    request(app).put(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  post: (url: string, body: object = {}) =>
    request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (url: string, body: object = {}) =>
    request(app).patch(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  del: (url: string) =>
    request(app).delete(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
});

let admin: { token: string; id: string };
let adminB: { token: string; id: string };
let emp: { token: string; id: string };
let cfg: { token: string; id: string };

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Var A', 'var-a');
  coB = await seedCompany(t.db, 'Var B', 'var-b');
  admin = await makeUser(coA, 'var-a', 'admin', null);
  adminB = await makeUser(coB, 'var-b', 'admin', null);
  emp = await makeUser(coA, 'var-a', 'emp', ['inventory.task.read']);
  cfg = await makeUser(coA, 'var-a', 'cfg', ['inventory.variance.configure']);
});
afterAll(async () => {
  await t.cleanup();
});

const names = (res: { body: { data: { name: string }[] } }): string[] =>
  res.body.data.map((r) => r.name);

describe('variance reasons', () => {
  it('CRUD with optimistic locking, soft delete and audit', async () => {
    const a = as(admin.token);
    const c = await a.post('/variance/reasons', { name: 'تلف' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body.data).toMatchObject({ name: 'تلف', active: true, version: 1 });
    const id = c.body.data.id as string;

    const u = await a.patch(`/variance/reasons/${id}`, { version: 1, name: 'تلف بضاعة' });
    expect(u.status).toBe(200);
    expect(u.body.data).toMatchObject({ name: 'تلف بضاعة', version: 2 });
    const stale = await a.patch(`/variance/reasons/${id}`, { version: 1, active: false });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    await a.post('/variance/reasons', { name: 'سرقة' });
    expect(names(await a.get('/variance/reasons'))).toEqual(['تلف بضاعة', 'سرقة']);
    // غير الفعّال يختفي من قائمة الاختيار. Inactive reasons leave the pick list.
    await a.patch(`/variance/reasons/${id}`, { version: 2, active: false });
    expect(names(await a.get('/variance/reasons?active=true'))).toEqual(['سرقة']);
    expect(names(await a.get('/variance/reasons'))).toHaveLength(2);

    expect((await a.del(`/variance/reasons/${id}`)).status).toBe(200);
    expect(names(await a.get('/variance/reasons'))).toEqual(['سرقة']);
    expect((await a.del(`/variance/reasons/${id}`)).status).toBe(404);

    const log = await withTenant(t.db, { companyId: coA }, ({ trx }) =>
      trx
        .selectFrom('audit_log')
        .select('action')
        .where('action', 'like', 'variance.reason_%')
        .execute(),
    );
    expect(log.map((l) => l.action).sort()).toEqual([
      'variance.reason_create',
      'variance.reason_create',
      'variance.reason_delete',
      'variance.reason_update',
      'variance.reason_update',
    ]);
  });

  it('a duplicate name (any case) is 409, and a deleted name can be reused', async () => {
    const a = as(admin.token);
    expect((await a.post('/variance/reasons', { name: 'خطأ عدّ' })).status).toBe(201);
    const dup = await a.post('/variance/reasons', { name: ' خطأ عدّ ' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('REASON_NAME_TAKEN');
    const list = (await a.get('/variance/reasons')).body.data as { id: string; name: string }[];
    const id = list.find((r) => r.name === 'خطأ عدّ')?.id as string;
    await a.del(`/variance/reasons/${id}`);
    expect((await a.post('/variance/reasons', { name: 'خطأ عدّ' })).status).toBe(201);
  });

  it('rejects bad input and a client companyId (400)', async () => {
    const a = as(admin.token);
    expect((await a.post('/variance/reasons', { name: '' })).status).toBe(400);
    expect((await a.post('/variance/reasons', { name: 'x', companyId: coB })).status).toBe(400);
    expect(
      (await a.patch('/variance/reasons/not-a-uuid', { version: 1, active: true })).status,
    ).toBe(404);
  });

  it('writing needs configure (403) but reading only needs task.read', async () => {
    expect((await as(emp.token).post('/variance/reasons', { name: 'z' })).status).toBe(403);
    expect((await as(emp.token).get('/variance/reasons')).status).toBe(200);
    expect((await as(cfg.token).post('/variance/reasons', { name: 'من المكلَّف' })).status).toBe(201);
    expect((await as(cfg.token).get('/variance/reasons')).status).toBe(403);
  });

  it("companies never see each other's reasons (404 on write, absent in lists)", async () => {
    const mine = await as(admin.token).post('/variance/reasons', { name: 'سري للشركة أ' });
    const id = mine.body.data.id as string;
    expect(names(await as(adminB.token).get('/variance/reasons'))).not.toContain('سري للشركة أ');
    expect(
      (await as(adminB.token).patch(`/variance/reasons/${id}`, { version: 1, active: false }))
        .status,
    ).toBe(404);
    expect((await as(adminB.token).del(`/variance/reasons/${id}`)).status).toBe(404);
    // نفس الاسم مسموح في شركة أخرى. The same name is fine in another company.
    expect(
      (await as(adminB.token).post('/variance/reasons', { name: 'سري للشركة أ' })).status,
    ).toBe(201);
  });
});

describe('variance threshold', () => {
  it('starts off, is set, replaced and cleared, with a version and audit', async () => {
    const a = as(admin.token);
    expect((await a.get('/variance/settings')).body.data).toEqual({ threshold: null, version: 0 });
    const set = await a.put('/variance/settings', { threshold: '250.5' });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.data).toEqual({ threshold: '250.5000', version: 1 });
    const again = await a.put('/variance/settings', { threshold: '100' });
    expect(again.body.data).toEqual({ threshold: '100.0000', version: 2 });
    const off = await a.put('/variance/settings', { threshold: null });
    expect(off.body.data).toEqual({ threshold: null, version: 3 });
    expect((await a.get('/variance/settings')).body.data).toEqual({ threshold: null, version: 3 });
    const log = await withTenant(t.db, { companyId: coA }, ({ trx }) =>
      trx
        .selectFrom('audit_log')
        .select('action')
        .where('action', '=', 'variance.threshold_set')
        .execute(),
    );
    expect(log).toHaveLength(3);
  });

  it('rejects non-positive or malformed values (400)', async () => {
    const a = as(admin.token);
    for (const threshold of ['0', '-5', 'abc', 10, ''])
      expect((await a.put('/variance/settings', { threshold })).status).toBe(400);
    expect((await a.put('/variance/settings', {})).status).toBe(400);
  });

  it('needs configure (403) and is isolated per company', async () => {
    expect((await as(emp.token).get('/variance/settings')).status).toBe(403);
    expect((await as(emp.token).put('/variance/settings', { threshold: '5' })).status).toBe(403);
    await as(admin.token).put('/variance/settings', { threshold: '77' });
    expect((await as(adminB.token).get('/variance/settings')).body.data.threshold).toBeNull();
    await as(adminB.token).put('/variance/settings', { threshold: '9' });
    expect((await as(admin.token).get('/variance/settings')).body.data.threshold).toBe('77.0000');
  });
});
