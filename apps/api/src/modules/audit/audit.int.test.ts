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
let plain: { token: string; id: string };
let emp: { token: string; id: string };
let whId: string;

type Entry = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorId: string;
  actorName: string;
  details: Record<string, unknown>;
};
const log = async (token: string, q = ''): Promise<{ data: Entry[]; meta: { total: number } }> => {
  const res = await as(token).get(`/audit-log${q}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const actions = async (token: string, q = ''): Promise<string[]> =>
  (await log(token, `?pageSize=100${q}`)).data.map((e) => e.action);

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Audit A', 'audit-a');
  coB = await seedCompany(t.db, 'Audit B', 'audit-b');
  adminA = await makeUser(coA, 'audit-a', 'admin', null);
  adminB = await makeUser(coB, 'audit-b', 'admin', null);
  plain = await makeUser(coA, 'audit-a', 'plain', [
    'inventory.task.read',
    'inventory.task.read_all',
    'identity.role.read',
    'identity.user.read',
  ]);
  emp = await makeUser(coA, 'audit-a', 'emp', ['inventory.task.read', 'inventory.task.scan']);
  const wh = await as(adminA.token).post('/warehouses', { code: 'MAIN', name: 'Main' });
  whId = wh.body.data.id as string;
});
afterAll(async () => {
  await t.cleanup();
});

describe('audit log', () => {
  it('records task start, export, close and cancel with actor, task number and no sensitive data', async () => {
    const mk = async (title: string) =>
      (await as(adminA.token).post('/tasks', { title, warehouseId: whId, assigneeIds: [emp.id] }))
        .body.data as { id: string; version: number; taskNo: number };
    const a = await mk('جرد أ');
    const started = await as(adminA.token).post(`/tasks/${a.id}/start`, { version: a.version });
    expect(started.status).toBe(200);
    expect((await as(adminA.token).get(`/tasks/${a.id}/results/export`)).status).toBe(200);
    const closed = await request(app)
      .post(`/api/v1/tasks/${a.id}/close`)
      .set('Authorization', `Bearer ${adminA.token}`)
      .set('Idempotency-Key', 'audit-close-1')
      .send({ version: started.body.data.version, acknowledgeFlagged: true });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    // إعادة الإغلاق بالمفتاح نفسه لا تكرر السجل. Replaying the close with the same key adds no second entry.
    const replay = await request(app)
      .post(`/api/v1/tasks/${a.id}/close`)
      .set('Authorization', `Bearer ${adminA.token}`)
      .set('Idempotency-Key', 'audit-close-1')
      .send({ version: started.body.data.version, acknowledgeFlagged: true });
    expect(replay.status).toBe(200);

    const b = await mk('جرد ب');
    expect(
      (await as(adminA.token).post(`/tasks/${b.id}/cancel`, { version: b.version })).status,
    ).toBe(200);

    const entries = (await log(adminA.token, `?pageSize=100&entityId=${a.id}`)).data;
    expect(entries.map((e) => e.action).sort()).toEqual([
      'task.close',
      'task.export',
      'task.start',
    ]);
    const close = entries.find((e) => e.action === 'task.close')!;
    expect(close.actorId).toBe(adminA.id);
    expect(close.actorName).toBeTruthy();
    expect(close.entityType).toBe('task');
    expect(close.details).toMatchObject({ taskNo: a.taskNo, acknowledgedFlagged: true });
    expect(await actions(adminA.token, `&entityId=${b.id}`)).toEqual(['task.cancel']);
  });

  it('writes nothing when the event itself fails (same transaction)', async () => {
    const tk = (
      await as(adminA.token).post('/tasks', {
        title: 'فاشل',
        warehouseId: whId,
        assigneeIds: [emp.id],
      })
    ).body.data as { id: string; version: number };
    const stale = await as(adminA.token).post(`/tasks/${tk.id}/start`, { version: tk.version + 5 });
    expect(stale.status).toBe(409);
    expect(await actions(adminA.token, `&entityId=${tk.id}`)).toEqual([]);
  });

  it('records role, role assignment, password reset and unknown-item decisions', async () => {
    const role = await as(adminA.token).post('/roles', {
      name: 'مراجع',
      permissions: ['inventory.task.read'],
    });
    expect(role.status, JSON.stringify(role.body)).toBe(201);
    const roleId = role.body.data.id as string;
    expect(
      (
        await as(adminA.token).patch(`/roles/${roleId}`, {
          version: role.body.data.version,
          permissions: ['inventory.task.read', 'inventory.task.scan'],
        })
      ).status,
    ).toBe(200);
    expect(
      (await as(adminA.token).put(`/users/${emp.id}/roles`, { roleIds: [roleId] })).status,
    ).toBe(200);
    expect((await as(adminA.token).del(`/roles/${roleId}`)).status).toBe(409); // ما زال مسنداً. Still assigned.
    expect((await as(adminA.token).put(`/users/${emp.id}/roles`, { roleIds: [] })).status).toBe(
      200,
    );
    expect((await as(adminA.token).del(`/roles/${roleId}`)).status).toBe(200);
    expect((await as(adminA.token).post(`/users/${emp.id}/reset-password`)).status).toBe(200);

    const mkPending = async (barcode: string) =>
      (await as(adminA.token).post('/pending-items', { barcode, name: `م ${barcode}` })).body
        .data as { id: string; version: number };
    const p1 = await mkPending('AUD-1');
    const p2 = await mkPending('AUD-2');
    const p3 = await mkPending('AUD-3');
    expect(
      (await as(adminA.token).post(`/pending-items/${p1.id}/approve`, { version: p1.version }))
        .status,
    ).toBe(200);
    expect(
      (
        await as(adminA.token).post(`/pending-items/${p2.id}/reject`, {
          version: p2.version,
          reason: 'مكرر',
        })
      ).status,
    ).toBe(200);
    const item = await as(adminA.token).post('/items', { barcode: 'AUD-ITEM', name: 'صنف' });
    expect(
      (
        await as(adminA.token).post(`/pending-items/${p3.id}/link`, {
          version: p3.version,
          itemId: item.body.data.id,
        })
      ).status,
    ).toBe(200);

    const all = await actions(adminA.token);
    for (const a of [
      'role.create',
      'role.update',
      'role.delete',
      'user.assign_roles',
      'user.reset_password',
      'pending_item.approve',
      'pending_item.reject',
      'pending_item.link',
    ])
      expect(all, a).toContain(a);
    expect(all.filter((a) => a === 'user.assign_roles')).toHaveLength(2);
    // فشل الحذف (409) لا يترك سجلاً. The failed delete (409) leaves no entry.
    expect(all.filter((a) => a === 'role.delete')).toHaveLength(1);
    const rej = (await log(adminA.token, '?pageSize=100&action=pending_item.reject')).data[0]!;
    expect(rej.details).toMatchObject({ barcode: 'AUD-2', reason: 'مكرر' });
  });

  it('filters by action prefix, exact action and actor; paginates newest first', async () => {
    const roles = await actions(adminA.token, '&action=role');
    expect(roles.length).toBeGreaterThan(0);
    expect(roles.every((a) => a.startsWith('role.'))).toBe(true);
    const exact = await log(adminA.token, '?action=task.start');
    expect(exact.data.every((e) => e.action === 'task.start')).toBe(true);
    const other = await log(adminA.token, `?actorId=${emp.id}`);
    expect(other.data).toEqual([]);
    const page1 = await log(adminA.token, '?pageSize=2&page=1');
    const page2 = await log(adminA.token, '?pageSize=2&page=2');
    expect(page1.data).toHaveLength(2);
    expect(new Set([...page1.data, ...page2.data].map((e) => e.id)).size).toBe(4);
    expect(page1.meta.total).toBeGreaterThan(4);
    const bad = await as(adminA.token).get('/audit-log?action=DROP');
    expect(bad.status).toBe(400);
  });

  it('requires identity.audit.read (403) and a token (401)', async () => {
    expect((await request(app).get('/api/v1/audit-log')).status).toBe(401);
    expect((await as(plain.token).get('/audit-log')).status).toBe(403);
  });

  it('never shows another company’s entries', async () => {
    expect((await log(adminB.token)).meta.total).toBe(0);
    await as(adminB.token).post('/roles', { name: 'ب', permissions: ['inventory.task.read'] });
    const b = await log(adminB.token);
    expect(b.meta.total).toBe(1);
    expect(b.data[0]!.action).toBe('role.create');
    expect((await actions(adminA.token)).filter((a) => a === 'role.create')).toHaveLength(1);
  });

  it('is append-only even for the table owner', async () => {
    await expect(t.db.updateTable('audit_log').set({ action: 'x.y' }).execute()).rejects.toThrow(
      /append-only/,
    );
    await expect(t.db.deleteFrom('audit_log').execute()).rejects.toThrow(/append-only/);
  });
});
