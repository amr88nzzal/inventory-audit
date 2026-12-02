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
  del: (url: string) =>
    request(app).delete(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
});

const ALL_TASK: Permission[] = [
  'inventory.warehouse.read',
  'inventory.warehouse.create',
  'inventory.task.read',
  'inventory.task.read_all',
  'inventory.task.create',
  'inventory.task.update',
  'inventory.task.start',
  'inventory.task.cancel',
  'inventory.task.balances',
  'inventory.task.scan',
];

let managerA: { token: string; id: string };
let emp1: { token: string; id: string };
let adminAu: { token: string; id: string };
let adminBu: { token: string; id: string };
let whMain: string;

const warehouse = async (token: string, code: string): Promise<string> => {
  const res = await as(token).post('/warehouses', { code, name: `WH ${code}` });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
};
type Task = {
  id: string;
  taskNo: number;
  version: number;
  status: string;
  assignees: { userId: string }[];
} & Record<string, unknown>;
const mk = async (token: string, body: Record<string, unknown>): Promise<Task> => {
  const res = await as(token).post('/tasks', { title: 'جرد', warehouseId: whMain, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Task A', 'task-a');
  coB = await seedCompany(t.db, 'Task B', 'task-b');
  adminAu = await makeUser(coA, 'task-a', 'admin', null);
  adminBu = await makeUser(coB, 'task-b', 'admin', null);
  managerA = await makeUser(coA, 'task-a', 'manager', ALL_TASK);
  emp1 = await makeUser(coA, 'task-a', 'emp1', ['inventory.task.read', 'inventory.task.scan']);

  whMain = await warehouse(adminAu.token, 'MAIN');
});
afterAll(async () => {
  await t.cleanup();
});

const NOW = '2026-11-27T10:00:00+03:00';
let seq = 5000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const count = (barcode: string, quantity: string, extra: Record<string, unknown> = {}) => ({
  id: eid(),
  kind: 'count',
  barcode,
  quantity,
  scannedAt: NOW,
  ...extra,
});
const send = (token: string, taskId: string, events: object[]) =>
  as(token).post(`/tasks/${taskId}/scans`, { events });
const item = async (token: string, barcode: string, body: object = {}): Promise<string> => {
  const res = await as(token).post('/items', { barcode, name: `صنف ${barcode}`, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
};
const csvPost = (token: string, id: string, csv: string) =>
  request(app)
    .post(`/api/v1/tasks/${id}/balances?mode=apply`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'text/csv')
    .send(csv);
// مهمة قيد التنفيذ بلقطة رصيد. A running task with a balance snapshot.
const running = async (csv: string, extra: Record<string, unknown> = {}): Promise<Task> => {
  const tk = await mk(managerA.token, { assigneeIds: [emp1.id], ...extra });
  if (csv) expect((await csvPost(managerA.token, tk.id, csv)).status).toBe(200);
  // رفع اللقطة يرفع النسخة، فنقرأها من جديد. Uploading the snapshot bumps the version, so re-read it.
  const fresh = (await as(managerA.token).get(`/tasks/${tk.id}`)).body.data as Task;
  const st = await as(managerA.token).post(`/tasks/${tk.id}/start`, { version: fresh.version });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  return st.body.data;
};
const rec = (token: string, id: string) => as(token).get(`/tasks/${id}/reconciliation/export`);
const lines = (text: string): string[] => text.replace('﻿', '').trimEnd().split('\r\n');

let keyN = 0;
const closeTask = async (tk: Task): Promise<void> => {
  const fresh = (await as(managerA.token).get(`/tasks/${tk.id}`)).body.data as Task;
  const closed = await request(app)
    .post(`/api/v1/tasks/${tk.id}/close`)
    .set('Authorization', `Bearer ${adminAu.token}`)
    .set('Idempotency-Key', `00000000-0000-7000-8000-00000001${String(++keyN).padStart(4, '0')}`)
    .send({ version: fresh.version, acknowledgeFlagged: true });
  expect(closed.status, JSON.stringify(closed.body)).toBe(200);
};

describe('reconciliation export', () => {
  beforeAll(async () => {
    await item(adminAu.token, 'R-A', { price: '2.5' });
    await item(adminAu.token, 'R-B', { price: '0.1' });
    await item(adminAu.token, 'R-C');
    await item(adminAu.token, 'R-M', { price: '9' });
  });

  it('closed task: only items with a variance, signed adjustment, exact value, headers and audit', async () => {
    const tk = await running('barcode,quantity\nR-A,10\nR-B,5\nR-C,4\nR-M,3\n');
    await send(emp1.token, tk.id, [
      count('R-A', '7'),
      count('R-B', '7.1'),
      count('R-C', '6'),
      count('R-M', '3'),
    ]);
    await closeTask(tk);
    const res = await rec(managerA.token, tk.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain(`task-${tk.taskNo}-reconciliation.csv`);
    expect(res.headers['cache-control']).toBe('no-store');
    const l = lines(res.text);
    expect(l[0]).toBe(
      'task_no,warehouse,barcode,name,base_unit,theoretical,counted,adjustment,direction,unit_price,adjustment_value',
    );
    // R-M مطابق فيُستبعد. R-M matches, so it is dropped.
    expect(l).toHaveLength(4);
    const by = (b: string): string => l.find((r) => r.split(',')[2] === b) as string;
    expect(by('R-A')).toBe(`${tk.taskNo},WH MAIN,R-A,صنف R-A,قطعة,10,7,-3,decrease,2.5,-7.5`);
    // 2.1 × 0.1 = 0.21 بلا خطأ عائم. no floating error.
    expect(by('R-B')).toMatch(/,5,7\.1,2\.1,increase,0\.1,0\.21$/);
    // بلا سعر: القيمة فارغة. No price: the value is empty.
    expect(by('R-C')).toMatch(/,4,6,2,increase,,$/);
    const audit = await withTenant(t.db, { companyId: coA }, ({ trx }) =>
      trx
        .selectFrom('audit_log')
        .select('action')
        .where('action', '=', 'task.reconciliation_export')
        .where('entity_id', '=', tk.id)
        .execute(),
    );
    expect(audit).toHaveLength(1);
  });

  it('a running task gets 409 TASK_NOT_CLOSED', async () => {
    const tk = await running('barcode,quantity\nR-A,10\n');
    const res = await rec(managerA.token, tk.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TASK_NOT_CLOSED');
  });

  it('403 without read_all, 401 without a token', async () => {
    const tk = await running('barcode,quantity\nR-A,10\n');
    await closeTask(tk);
    expect((await rec(emp1.token, tk.id)).status).toBe(403);
    expect((await request(app).get(`/api/v1/tasks/${tk.id}/reconciliation/export`)).status).toBe(
      401,
    );
  });

  it('another company gets 404 and never the rows', async () => {
    const tk = await running('barcode,quantity\nR-A,10\n');
    await send(emp1.token, tk.id, [count('R-A', '1')]);
    await closeTask(tk);
    const res = await rec(adminBu.token, tk.id);
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('R-A');
  });
});
