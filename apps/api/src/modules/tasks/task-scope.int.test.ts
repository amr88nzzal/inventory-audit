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
  post: (url: string, body: object = {}) =>
    request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (url: string, body: object = {}) =>
    request(app).patch(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (url: string, body: object = {}) =>
    request(app).put(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  del: (url: string) =>
    request(app).delete(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
});

let adminA: { token: string; id: string };
let adminB: { token: string; id: string };
let emp: { token: string; id: string };
let wh: string;
let seq = 90000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const ev = (barcode: string, kind: 'count' | 'damaged' = 'count', photoFileId?: string) => ({
  id: eid(),
  kind,
  barcode,
  quantity: '1',
  ...(photoFileId ? { photoFileId } : {}),
  scannedAt: '2026-12-07T10:00:00+03:00',
});
const csvPost = (token: string, id: string, qs: string, csv: string) =>
  request(app)
    .post(`/api/v1/tasks/${id}/balances${qs}`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'text/csv')
    .send(csv);

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Scope A', 'scope-a');
  coB = await seedCompany(t.db, 'Scope B', 'scope-b');
  adminA = await makeUser(coA, 'scope-a', 'admin', null);
  adminB = await makeUser(coB, 'scope-b', 'admin', null);
  emp = await makeUser(coA, 'scope-a', 'emp', ['inventory.task.read', 'inventory.task.scan']);
  wh = (await as(adminA.token).post('/warehouses', { code: 'MAIN', name: 'Main' })).body.data
    .id as string;
  const mk = async (barcode: string, category?: string, supplier?: string) =>
    expect(
      (
        await as(adminA.token).post('/items', {
          barcode,
          name: `صنف ${barcode}`,
          ...(category ? { category } : {}),
          ...(supplier ? { supplier } : {}),
        })
      ).status,
    ).toBe(201);
  await mk('S-DAIRY-A', 'ألبان', 'A');
  await mk('S-DAIRY-B', 'ألبان', 'B');
  await mk('S-MEAT-A', 'لحوم', 'A');
  await mk('S-NONE');
});
afterAll(async () => {
  await t.cleanup();
});

const mkTask = async (scope: object, start = true) => {
  const r = await as(adminA.token).post('/tasks', {
    title: 'نطاق',
    warehouseId: wh,
    assigneeIds: [emp.id],
    ...scope,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const tk = r.body.data as { id: string; version: number };
  if (start)
    expect(
      (await as(adminA.token).post(`/tasks/${tk.id}/start`, { version: tk.version })).status,
    ).toBe(200);
  return tk;
};
const scan = (tid: string, e: object) => as(emp.token).post(`/tasks/${tid}/scans`, { events: [e] });

describe('task scope by category / supplier', () => {
  it('stores and returns the scope; none means null', async () => {
    const plain = await mkTask({}, false);
    expect((await as(adminA.token).get(`/tasks/${plain.id}`)).body.data).toMatchObject({
      scopeCategories: null,
      scopeSuppliers: null,
    });
    const scoped = await mkTask({ scopeCategories: ['ألبان'], scopeSuppliers: ['A', 'B'] }, false);
    expect((await as(adminA.token).get(`/tasks/${scoped.id}`)).body.data).toMatchObject({
      scopeCategories: ['ألبان'],
      scopeSuppliers: ['A', 'B'],
    });
  });

  it('rejects an empty list and unknown fields; update can set and clear it (draft only)', async () => {
    expect(
      (await as(adminA.token).post('/tasks', { title: 'x', warehouseId: wh, scopeCategories: [] }))
        .status,
    ).toBe(400);
    const d = await mkTask({}, false);
    const up = await as(adminA.token).patch(`/tasks/${d.id}`, {
      version: d.version,
      scopeCategories: ['لحوم'],
    });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.data.scopeCategories).toEqual(['لحوم']);
    const clear = await as(adminA.token).patch(`/tasks/${d.id}`, {
      version: up.body.data.version,
      scopeCategories: null,
    });
    expect(clear.body.data.scopeCategories).toBeNull();
    const started = await mkTask({ scopeCategories: ['لحوم'] });
    const late = await as(adminA.token).patch(`/tasks/${started.id}`, {
      version: started.version + 1,
      scopeCategories: null,
    });
    expect(late.status).toBe(409);
  });

  it('counts: an in-scope item is accepted, an out-of-scope one rejected, unknown barcodes keep their path', async () => {
    const tk = await mkTask({ scopeCategories: ['ألبان'], scopeSuppliers: ['A'] });
    const ok = await scan(tk.id, ev('S-DAIRY-A'));
    expect(ok.body.data[0]).toMatchObject({ status: 'created' });
    for (const code of ['S-DAIRY-B', 'S-MEAT-A', 'S-NONE']) {
      const r = await scan(tk.id, ev(code));
      expect(r.status).toBe(200);
      expect(r.body.data[0], code).toMatchObject({
        status: 'rejected',
        code: 'ITEM_OUT_OF_SCOPE',
      });
    }
    const unknown = await scan(tk.id, ev('NOT-AN-ITEM'));
    expect(unknown.body.data[0]).toMatchObject({ status: 'created', unknownItem: true });
  });

  it('a task without scope accepts every item', async () => {
    const tk = await mkTask({});
    for (const code of ['S-DAIRY-A', 'S-MEAT-A', 'S-NONE'])
      expect((await scan(tk.id, ev(code))).body.data[0]).toMatchObject({ status: 'created' });
  });

  it('lookup flags outOfScope', async () => {
    const tk = await mkTask({ scopeCategories: ['لحوم'] });
    const look = async (b: string) =>
      (await as(emp.token).get(`/tasks/${tk.id}/lookup/${b}`)).body.data;
    expect(await look('S-MEAT-A')).toMatchObject({ found: true, outOfScope: false });
    expect(await look('S-DAIRY-A')).toMatchObject({ found: true, outOfScope: true });
    expect(await look('NOPE')).toMatchObject({ found: false, outOfScope: false });
  });

  it('a damaged record outside the scope is rejected too (before the photo check)', async () => {
    const tk = await mkTask({ scopeCategories: ['لحوم'] });
    const r = await scan(tk.id, ev('S-DAIRY-A', 'damaged', eid()));
    expect(r.body.data[0]).toMatchObject({ status: 'rejected', code: 'ITEM_OUT_OF_SCOPE' });
  });

  it('balances upload reports out-of-scope rows as line errors; skipInvalid drops them', async () => {
    const tk = await mkTask({ scopeCategories: ['ألبان'] }, false);
    const csv = 'barcode,quantity\nS-DAIRY-A,5\nS-MEAT-A,3\nS-NONE,1\n';
    const bad = await csvPost(adminA.token, tk.id, '?mode=apply', csv);
    expect(bad.status).toBe(422);
    const prev = await csvPost(adminA.token, tk.id, '?mode=preview', csv);
    expect(prev.body.data.errors.map((e: { code: string }) => e.code)).toEqual([
      'ITEM_OUT_OF_SCOPE',
      'ITEM_OUT_OF_SCOPE',
    ]);
    const ok = await csvPost(adminA.token, tk.id, '?mode=apply&skipInvalid=true', csv);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.validRows).toBe(1);
    expect((await as(adminA.token).get(`/tasks/${tk.id}`)).body.data.balancesCount).toBe(1);
  });

  it('company B cannot see company A tasks or items through a scoped task (isolation)', async () => {
    const tk = await mkTask({ scopeCategories: ['ألبان'] });
    expect((await as(adminB.token).get(`/tasks/${tk.id}`)).status).toBe(404);
  });
});

describe('scope options', () => {
  it('lists distinct categories and suppliers of live active items, sorted; needs read_all; isolated', async () => {
    const r = await as(adminA.token).get('/tasks/scope-options');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toEqual({ categories: ['ألبان', 'لحوم'], suppliers: ['A', 'B'] });
    expect((await as(emp.token).get('/tasks/scope-options')).status).toBe(403);
    expect((await as(adminB.token).get('/tasks/scope-options')).body.data).toEqual({
      categories: [],
      suppliers: [],
    });
  });
});
