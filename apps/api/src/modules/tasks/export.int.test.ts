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
let whOther: string;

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
  whOther = await warehouse(adminAu.token, 'OTHER');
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
const exp = (token: string, id: string, qs = '') =>
  as(token).get(`/tasks/${id}/results/export${qs}`);
const lines = (text: string): string[] => text.replace('﻿', '').trimEnd().split('\r\n');

describe('results CSV export', () => {
  beforeAll(async () => {
    await item(adminAu.token, 'X-A');
    await item(adminAu.token, 'X-B');
    await item(adminAu.token, '=EVIL', { name: '=HYPERLINK("x")' });
  });

  it('exports every row (not one page) with the header, BOM, CSV headers and safe text', async () => {
    const tk = await running('barcode,quantity\nX-A,10\nX-B,5\n=EVIL,1\n');
    await send(emp1.token, tk.id, [count('X-A', '7'), count('X-B', '5'), count('=EVIL', '1')]);
    const res = await exp(managerA.token, tk.id, '?pageSize=1&sort=barcode');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain(`task-${tk.taskNo}-results.csv`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text.startsWith('﻿')).toBe(true);
    const l = lines(res.text);
    expect(l[0]).toBe(
      'barcode,name,base_unit,theoretical,counted,difference,difference_pct,status,flagged_for_recount,recount_pending,round',
    );
    // 3 أصناف رغم pageSize=1: التصدير بلا ترقيم. 3 items despite pageSize=1: the export is not paged.
    expect(l).toHaveLength(4);
    expect(l.some((r) => r.startsWith('X-A,') && r.includes(',10,7,-3,-30,short,yes,no,1'))).toBe(
      true,
    );
    // الحقن: الباركود والاسم يسبقهما '. Injection: barcode and name get a leading '.
    const evil = l.find((r) => r.includes("'=EVIL")) as string;
    expect(evil.startsWith('\'=EVIL,"\'=HYPERLINK(""x"")",')).toBe(true);
  });

  it('applies the same filter, search and tolerance as the results view', async () => {
    const tk = await running('barcode,quantity\nX-A,10\nX-B,5\n');
    await send(emp1.token, tk.id, [count('X-A', '7'), count('X-B', '5')]);
    const short = lines((await exp(managerA.token, tk.id, '?filter=short')).text);
    expect(short).toHaveLength(2);
    expect(short[1]).toMatch(/^X-A,/);
    const q = lines((await exp(managerA.token, tk.id, '?q=X-B')).text);
    expect(q).toHaveLength(2);
    expect(q[1]).toMatch(/^X-B,/);
    // التفاوت 50% يجعل -30% ما زال معلَّماً؛ 40 لا. Tolerance 50% leaves -30% unflagged.
    const tol = lines((await exp(managerA.token, tk.id, '?tolerancePct=50&filter=flagged')).text);
    expect(tol).toHaveLength(1);
    const view = (await as(managerA.token).get(`/tasks/${tk.id}/results?filter=short`)).body
      .data as { barcode: string }[];
    expect(view.map((r) => r.barcode)).toEqual(['X-A']);
  });

  it('after close the frozen result is exported', async () => {
    const tk = await running('barcode,quantity\nX-A,10\n');
    await send(emp1.token, tk.id, [count('X-A', '7')]);
    const fresh = (await as(managerA.token).get(`/tasks/${tk.id}`)).body.data as Task;
    const closed = await request(app)
      .post(`/api/v1/tasks/${tk.id}/close`)
      .set('Authorization', `Bearer ${adminAu.token}`)
      .set('Idempotency-Key', '00000000-0000-7000-8000-00000000f001')
      .send({ version: fresh.version, acknowledgeFlagged: true });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    // بعد الإغلاق لا أثر لعدّ لاحق ولا للتفاوت المطلوب: المجمَّد ثابت. After close the frozen copy is fixed.
    const l = lines((await exp(managerA.token, tk.id, '?tolerancePct=99')).text);
    expect(l[1]).toMatch(/^X-A,.*,10,7,-3,-30,short,yes,no,1$/);
  });

  it('403 without read_all (a blind-count employee), 401 without a token', async () => {
    const tk = await running('barcode,quantity\nX-A,10\n');
    expect((await exp(emp1.token, tk.id)).status).toBe(403);
    expect((await request(app).get(`/api/v1/tasks/${tk.id}/results/export`)).status).toBe(401);
  });

  it('another company gets 404 and never the rows', async () => {
    const tk = await running('barcode,quantity\nX-A,10\n');
    const res = await exp(adminBu.token, tk.id);
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('X-A');
  });

  it('rejects invalid query values with 400', async () => {
    const tk = await running('barcode,quantity\nX-A,10\n');
    expect((await exp(managerA.token, tk.id, '?filter=nope')).status).toBe(400);
    expect((await exp(managerA.token, tk.id, '?tolerancePct=abc')).status).toBe(400);
  });
});
