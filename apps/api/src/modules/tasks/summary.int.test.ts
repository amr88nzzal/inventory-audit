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
let emp1: { token: string; id: string };
let emp2: { token: string; id: string };
let whMain: string;
let whOther: string;

type Sum = {
  counts: Record<string, number>;
  dueToStart: number;
  inProgress: {
    id: string;
    title: string;
    countedItems: number | null;
    balancesCount: number | null;
    blindCount: boolean;
  }[];
};
const summary = async (token: string): Promise<Sum> => {
  const res = await as(token).get('/tasks/summary');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const mk = async (title: string, extra: Record<string, unknown> = {}, wh = whMain) => {
  const res = await as(adminA.token).post('/tasks', {
    title,
    warehouseId: wh,
    assigneeIds: [emp1.id],
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: string; version: number };
};
const start = async (tk: { id: string; version: number }) => {
  const res = await as(adminA.token).post(`/tasks/${tk.id}/start`, { version: tk.version });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
let seq = 40000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const count = (barcode: string, quantity: string) => ({
  id: eid(),
  kind: 'count',
  barcode,
  quantity,
  scannedAt: '2026-12-01T10:00:00+03:00',
});

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Sum A', 'sum-a');
  coB = await seedCompany(t.db, 'Sum B', 'sum-b');
  adminA = await makeUser(coA, 'sum-a', 'admin', null);
  adminB = await makeUser(coB, 'sum-b', 'admin', null);
  emp1 = await makeUser(coA, 'sum-a', 'emp1', ['inventory.task.read', 'inventory.task.scan']);
  emp2 = await makeUser(coA, 'sum-a', 'emp2', ['inventory.task.read', 'inventory.task.scan']);
  whMain = (await as(adminA.token).post('/warehouses', { code: 'MAIN', name: 'Main' })).body.data
    .id as string;
  whOther = (await as(adminA.token).post('/warehouses', { code: 'BR1', name: 'Br' })).body.data
    .id as string;
  for (const bc of ['S-1', 'S-2', 'S-3', 'S-4'])
    await as(adminA.token).post('/items', { barcode: bc, name: bc });
});
afterAll(async () => {
  await t.cleanup();
});

describe('task summary', () => {
  it('is empty for a company with no tasks', async () => {
    const s = await summary(adminB.token);
    expect(s.counts).toEqual({ draft: 0, in_progress: 0, closed: 0, cancelled: 0 });
    expect(s.dueToStart).toBe(0);
    expect(s.inProgress).toEqual([]);
  });

  it('counts by status, due drafts, and in-progress progress without voided counts', async () => {
    await mk('مسودة');
    await mk('مسودة موعدها حان');
    await t.db
      .updateTable('audit_tasks')
      .set({ starts_at: new Date(Date.now() - 3_600_000) })
      .where('title', '=', 'مسودة موعدها حان')
      .execute();
    for (const n of ['أ', 'ب'])
      await mk(`مسودة موعدها لاحق ${n}`, {
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    const cancelled = await mk('ملغاة');
    expect(
      (await as(adminA.token).post(`/tasks/${cancelled.id}/cancel`, { version: cancelled.version }))
        .status,
    ).toBe(200);
    const run = await mk('جارية');
    await request(app)
      .post(`/api/v1/tasks/${run.id}/balances?mode=apply`)
      .set('Authorization', `Bearer ${adminA.token}`)
      .set('Content-Type', 'text/csv')
      .send('barcode,quantity\nS-1,10\nS-2,5\nS-3,1\nS-4,2\n');
    const fresh = (await as(adminA.token).get(`/tasks/${run.id}`)).body.data;
    await start(fresh);
    const c1 = count('S-1', '4');
    const post = await as(emp1.token).post(`/tasks/${run.id}/scans`, {
      events: [c1, count('S-1', '6'), count('S-2', '5'), count('S-3', '1')],
    });
    expect(post.status, JSON.stringify(post.body)).toBe(200);
    // إبطال عدّة S-3 الوحيدة: يسقط الصنف من التقدم. Voiding the only S-3 count drops that item from progress.
    const s3 = (await as(adminA.token).get(`/tasks/${run.id}/scans?pageSize=100`)).body.data.find(
      (r: { barcode: string }) => r.barcode === 'S-3',
    );
    const v = await as(emp1.token).post(`/tasks/${run.id}/scans`, {
      events: [{ id: eid(), kind: 'void', voidsId: s3.id, scannedAt: '2026-12-01T10:05:00+03:00' }],
    });
    expect(v.status, JSON.stringify(v.body)).toBe(200);

    const s = await summary(adminA.token);
    expect(s.counts).toEqual({ draft: 4, in_progress: 1, closed: 0, cancelled: 1 });
    expect(s.dueToStart).toBe(1);
    expect(s.inProgress).toHaveLength(1);
    expect(s.inProgress[0]).toMatchObject({ id: run.id, balancesCount: 4, countedItems: 2 });
  });

  it('a user without read_all sees only assigned tasks and their own counts', async () => {
    const s = await summary(emp1.token);
    expect(s.counts).toEqual({ draft: 4, in_progress: 1, closed: 0, cancelled: 1 });
    const other = await summary(emp2.token);
    expect(other.counts).toEqual({ draft: 0, in_progress: 0, closed: 0, cancelled: 0 });
    expect(other.inProgress).toEqual([]);
  });

  it('respects the user’s warehouse scope', async () => {
    const tk = await mk('فرع آخر', {}, whOther);
    await start(tk);
    expect((await summary(emp1.token)).counts.in_progress).toBe(2);
    expect(
      (await as(adminA.token).put(`/users/${emp1.id}/warehouses`, { warehouseIds: [whMain] }))
        .status,
    ).toBe(200);
    expect((await summary(emp1.token)).counts.in_progress).toBe(1);
    expect((await summary(adminA.token)).counts.in_progress).toBe(2);
  });

  it('hides progress of a blind task from users who cannot see results', async () => {
    const tk = await mk('عدّ أعمى', { blindCount: true });
    await start(tk);
    await as(emp1.token).post(`/tasks/${tk.id}/scans`, { events: [count('S-1', '1')] });
    const mine = (await summary(emp1.token)).inProgress.find((x) => x.id === tk.id)!;
    expect(mine.blindCount).toBe(true);
    expect(mine.countedItems).toBeNull();
    expect(mine.balancesCount).toBeNull();
    const all = (await summary(adminA.token)).inProgress.find((x) => x.id === tk.id)!;
    expect(all.countedItems).toBe(1);
    expect(all.balancesCount).toBe(0);
  });

  it('keeps only the five most recent in-progress tasks, and never leaks across companies', async () => {
    for (let i = 0; i < 6; i++) await start(await mk(`جارية ${i}`));
    const s = await summary(adminA.token);
    expect(s.inProgress).toHaveLength(5);
    // الأحدث بدءاً أولاً. Most recently started first.
    expect(s.inProgress.map((x) => x.title)).toEqual([5, 4, 3, 2, 1].map((i) => `جارية ${i}`));
    expect(s.counts.in_progress).toBeGreaterThan(5);
    expect((await summary(adminB.token)).counts.in_progress).toBe(0);
  });

  it('requires inventory.task.read (401/403)', async () => {
    expect((await request(app).get('/api/v1/tasks/summary')).status).toBe(401);
    const none = await makeUser(coA, 'sum-a', 'none', ['inventory.item.read']);
    expect((await as(none.token).get('/tasks/summary')).status).toBe(403);
  });
});
