import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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

let approver: { token: string; id: string };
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
  approver = await makeUser(coA, 'task-a', 'approver', [
    'inventory.task.read',
    'inventory.task.read_all',
    'inventory.task.approve_variance',
  ]);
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

let keyN = 0;
const tryClose = async (tk: Task) => {
  const fresh = (await as(managerA.token).get(`/tasks/${tk.id}`)).body.data as Task;
  return request(app)
    .post(`/api/v1/tasks/${tk.id}/close`)
    .set('Authorization', `Bearer ${adminAu.token}`)
    .set('Idempotency-Key', `00000000-0000-7000-8000-00000002${String(++keyN).padStart(4, '0')}`)
    .send({ version: fresh.version, acknowledgeFlagged: true });
};
const list = (token: string, id: string) => as(token).get(`/tasks/${id}/variance-approvals`);
const approve = (token: string, id: string, body: object) =>
  as(token).post(`/tasks/${id}/variance-approvals`, body);
const setThreshold = async (threshold: string | null) =>
  expect((await as(adminAu.token).put('/variance/settings', { threshold })).status).toBe(200);
const reason = async (name: string): Promise<string> => {
  const res = await as(adminAu.token).post('/variance/reasons', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
};
type Appr = { threshold: string | null; items: Record<string, unknown>[] };

describe('variance approval gate', () => {
  let idA: string;
  let idB: string;
  let idC: string;
  let reasonId: string;
  beforeAll(async () => {
    idA = await item(adminAu.token, 'V-A', { price: '10' });
    idB = await item(adminAu.token, 'V-B', { price: '10' });
    idC = await item(adminAu.token, 'V-C');
    reasonId = await reason('تلف');
  });
  afterEach(async () => {
    await setThreshold(null);
  });
  // مهمة: A فرقه -4 (قيمة 40)، B فرقه -2 (قيمة 20)، C بلا سعر وفرقه -9. A -4 (value 40), B -2 (value 20), C has no price and -9.
  const prepared = async (): Promise<Task> => {
    const tk = await running('barcode,quantity\nV-A,10\nV-B,10\nV-C,10\n');
    await send(emp1.token, tk.id, [count('V-A', '6'), count('V-B', '8'), count('V-C', '1')]);
    return tk;
  };

  it('without a threshold nothing needs approval and closing is untouched', async () => {
    const tk = await prepared();
    expect((await list(approver.token, tk.id)).body.data).toEqual({ threshold: null, items: [] });
    expect((await tryClose(tk)).status).toBe(200);
  });

  it('lists only items strictly above the threshold; a priceless item never blocks', async () => {
    await setThreshold('20');
    const tk = await prepared();
    const data = (await list(approver.token, tk.id)).body.data as Appr;
    expect(data.threshold).toBe('20.0000');
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({
      itemId: idA,
      barcode: 'V-A',
      difference: '-4',
      unitPrice: '10',
      value: '40',
      approved: false,
      reasonName: null,
    });
    void idB;
    void idC;
  });

  it('blocks closing (even when acknowledged) until approved, then closes', async () => {
    await setThreshold('20');
    const tk = await prepared();
    const blocked = await tryClose(tk);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('VARIANCE_APPROVAL_REQUIRED');
    expect(blocked.body.error.details).toEqual({ unapproved: 1 });

    const ok = await approve(approver.token, tk.id, { itemId: idA, reasonId, note: 'عُدّ مرتين' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data).toMatchObject({
      approved: true,
      reasonId,
      reasonName: 'تلف',
      note: 'عُدّ مرتين',
      approvedBy: 'approver display',
    });
    expect((await tryClose(tk)).status).toBe(200);
    // بعد الإغلاق تبقى الاعتمادات ظاهرة من النتيجة المجمَّدة. After close the approvals still show, from the frozen result.
    const after = (await list(approver.token, tk.id)).body.data as Appr;
    expect(after.items[0]).toMatchObject({ itemId: idA, approved: true, reasonName: 'تلف' });
  });

  it('an approval goes stale when a later count changes the difference', async () => {
    await setThreshold('20');
    const tk = await prepared();
    expect((await approve(approver.token, tk.id, { itemId: idA, reasonId })).status).toBe(200);
    await send(emp1.token, tk.id, [count('V-A', '1')]);
    const data = (await list(approver.token, tk.id)).body.data as Appr;
    expect(data.items[0]).toMatchObject({ difference: '-3', value: '30', approved: false });
    expect((await tryClose(tk)).body.error.code).toBe('VARIANCE_APPROVAL_REQUIRED');
    // إعادة الاعتماد بالفرق الجديد تفتح الإغلاق وتستبدل السبب. Re-approving the new difference opens closing and replaces the reason.
    const other = await reason('خطأ إدخال');
    const again = await approve(approver.token, tk.id, { itemId: idA, reasonId: other });
    expect(again.body.data).toMatchObject({ approved: true, reasonName: 'خطأ إدخال' });
    expect((await tryClose(tk)).status).toBe(200);
  });

  it('a lowered-away variance no longer needs approval (raising the threshold unblocks)', async () => {
    await setThreshold('20');
    const tk = await prepared();
    expect((await tryClose(tk)).status).toBe(409);
    await setThreshold('100');
    expect(((await list(approver.token, tk.id)).body.data as Appr).items).toHaveLength(0);
    expect((await tryClose(tk)).status).toBe(200);
  });

  it('validates the reason, the item and the task state', async () => {
    await setThreshold('20');
    const tk = await prepared();
    const gone = await reason('محذوف');
    await as(adminAu.token).del(`/variance/reasons/${gone}`);
    const off = await reason('معطّل');
    await as(adminAu.token).patch(`/variance/reasons/${off}`, { version: 1, active: false });
    const foreign = (await as(adminBu.token).post('/variance/reasons', { name: 'أجنبي' })).body.data
      .id as string;
    for (const bad of [gone, off, foreign, '00000000-0000-7000-8000-000000000999']) {
      const res = await approve(approver.token, tk.id, { itemId: idA, reasonId: bad });
      expect(res.status, bad).toBe(400);
      expect(res.body.error.code).toBe('INVALID_REASON');
    }
    // B بقيمة 20 (لا تتجاوز الحد) وC بلا سعر وصنف غريب: لا يحتاجون اعتماداً. B (20), C (no price) and a stranger need none.
    for (const id of [idB, idC, '00000000-0000-7000-8000-000000000998']) {
      const res = await approve(approver.token, tk.id, { itemId: id, reasonId });
      expect(res.status, id).toBe(409);
      expect(res.body.error.code).toBe('APPROVAL_NOT_REQUIRED');
    }
    expect((await approve(approver.token, tk.id, { itemId: 'x', reasonId })).status).toBe(400);
    expect((await approve(approver.token, tk.id, { itemId: idA, reasonId, extra: 1 })).status).toBe(
      400,
    );
    await approve(approver.token, tk.id, { itemId: idA, reasonId });
    expect((await tryClose(tk)).status).toBe(200);
    // مهمة مغلقة لا تقبل اعتماداً. A closed task takes no approval.
    const closed = await approve(approver.token, tk.id, { itemId: idA, reasonId });
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('permissions: approving needs approve_variance, listing needs read_all', async () => {
    await setThreshold('20');
    const tk = await prepared();
    expect((await approve(managerA.token, tk.id, { itemId: idA, reasonId })).status).toBe(403);
    expect((await approve(emp1.token, tk.id, { itemId: idA, reasonId })).status).toBe(403);
    expect((await list(emp1.token, tk.id)).status).toBe(403);
    expect((await list(managerA.token, tk.id)).status).toBe(200);
    expect(
      (
        await request(app)
          .post(`/api/v1/tasks/${tk.id}/variance-approvals`)
          .send({ itemId: idA, reasonId })
      ).status,
    ).toBe(401);
  });

  it('another company gets 404 and the approval is audited', async () => {
    await setThreshold('20');
    const tk = await prepared();
    expect((await list(adminBu.token, tk.id)).status).toBe(404);
    expect((await approve(adminBu.token, tk.id, { itemId: idA, reasonId })).status).toBe(404);
    await approve(approver.token, tk.id, { itemId: idA, reasonId });
    const log = await withTenant(t.db, { companyId: coA }, ({ trx }) =>
      trx
        .selectFrom('audit_log')
        .select(['actor_id', 'details'])
        .where('action', '=', 'task.variance_approve')
        .where('entity_id', '=', tk.id)
        .execute(),
    );
    expect(log).toHaveLength(1);
    expect(log[0]?.actor_id).toBe(approver.id);
    expect(log[0]?.details).toMatchObject({ itemId: idA, reasonId, difference: '-4', value: '40' });
  });
});
