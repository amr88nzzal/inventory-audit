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
  'inventory.task.close',
];

let managerA: { token: string; id: string };
let emp1: { token: string; id: string };
let emp2: { token: string; id: string };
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
  emp1 = await makeUser(coA, 'task-a', 'emp1', [
    'inventory.task.read',
    'inventory.task.scan',
    'inventory.file.upload',
  ]);
  emp2 = await makeUser(coA, 'task-a', 'emp2', [
    'inventory.task.read',
    'inventory.task.scan',
    'inventory.file.upload',
  ]);

  whMain = await warehouse(adminAu.token, 'MAIN');
});
afterAll(async () => {
  await t.cleanup();
});

const NOW = '2026-11-27T10:00:00+03:00';
let seq = 0;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const count = (barcode: string, quantity: string, extra: Record<string, unknown> = {}) => ({
  id: eid(),
  kind: 'count',
  barcode,
  quantity,
  scannedAt: NOW,
  ...extra,
});
const damaged = (
  barcode: string,
  quantity: string,
  photoFileId: string,
  extra: Record<string, unknown> = {},
) => ({ id: eid(), kind: 'damaged', barcode, quantity, photoFileId, scannedAt: NOW, ...extra });
const send = (token: string, taskId: string, events: object[]) =>
  as(token).post(`/tasks/${taskId}/scans`, { events });
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const photo = async (token: string, purpose = 'damage_photo'): Promise<string> => {
  const res = await request(app)
    .post(`/api/v1/files?purpose=${purpose}`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'image/jpeg')
    .send(JPEG);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
};
const item = async (token: string, barcode: string, body: object = {}): Promise<string> => {
  const res = await as(token).post('/items', { barcode, name: `صنف ${barcode}`, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
};
const running = async (csv: string): Promise<Task> => {
  const tk = await mk(managerA.token, { assigneeIds: [emp1.id] });
  if (csv) {
    const up = await request(app)
      .post(`/api/v1/tasks/${tk.id}/balances?mode=apply`)
      .set('Authorization', `Bearer ${managerA.token}`)
      .set('Content-Type', 'text/csv')
      .send(csv);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
  }
  const fresh = (await as(managerA.token).get(`/tasks/${tk.id}`)).body.data as Task;
  const st = await as(managerA.token).post(`/tasks/${tk.id}/start`, { version: fresh.version });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  return st.body.data;
};
type Row = { barcode: string; counted: string; difference: string; damaged: string };
const results = async (id: string) =>
  (await as(managerA.token).get(`/tasks/${id}/results?pageSize=100`)).body as {
    data: Row[];
    meta: { summary: Record<string, string | number> };
  };

const mkB = async (): Promise<string> => {
  const w = await as(adminBu.token).post('/warehouses', { code: 'WB', name: 'WB' });
  const c = await as(adminBu.token).post('/tasks', {
    title: 'ب',
    warehouseId: w.body.data.id,
    assigneeIds: [adminBu.id],
  });
  const st = await as(adminBu.token).post(`/tasks/${c.body.data.id}/start`, {
    version: c.body.data.version,
  });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  return c.body.data.id as string;
};

describe('damaged quantity', () => {
  beforeAll(async () => {
    await item(adminAu.token, 'D-A');
    await item(adminAu.token, 'D-B');
    await item(adminAu.token, 'D-BOX', { units: [{ name: 'كرتون', factor: '12' }] });
  });

  it('is stored apart: the count and the variance ignore it, the damaged column shows it', async () => {
    const tk = await running('barcode,quantity\nD-A,10\nD-B,5\n');
    const p1 = await photo(emp1.token);
    const p2 = await photo(emp1.token);
    const res = await send(emp1.token, tk.id, [
      count('D-A', '8'),
      damaged('D-A', '2', p1),
      damaged('D-A', '1', p2),
    ]);
    expect(res.body.data.map((r: { status: string }) => r.status)).toEqual([
      'created',
      'created',
      'created',
    ]);
    const out = await results(tk.id);
    const a = out.data.find((r) => r.barcode === 'D-A') as Row;
    expect(a).toMatchObject({ counted: '8', difference: '-2', damaged: '3' });
    const b = out.data.find((r) => r.barcode === 'D-B') as Row;
    expect(b).toMatchObject({ counted: '0', damaged: '0' });
    expect(out.meta.summary.damagedQuantity).toBe('3');
  });

  it('converts the unit to base and counts a damaged-only item in the total', async () => {
    const tk = await running('barcode,quantity\nD-A,1\n');
    const unit = await withTenant(
      t.db,
      { companyId: coA },
      async ({ trx }) =>
        (
          await trx
            .selectFrom('item_units')
            .select('id')
            .where('name', '=', 'كرتون')
            .executeTakeFirstOrThrow()
        ).id,
    );
    const p = await photo(emp1.token);
    const p3 = await photo(emp1.token);
    await send(emp1.token, tk.id, [
      damaged('D-BOX', '2', p, { unitId: unit }),
      damaged('GHOST-D', '4', p3),
    ]);
    const out = await results(tk.id);
    // 2 كرتون = 24 + 4 مجهولة. 2 cartons = 24 plus 4 unknown.
    expect(out.meta.summary.damagedQuantity).toBe('28');
    expect(out.data.find((r) => r.barcode === 'D-BOX')).toBeUndefined();
  });

  it('a voided damaged record no longer counts, and only its owner can void it', async () => {
    const tk = await running('barcode,quantity\nD-A,10\n');
    const p = await photo(emp1.token);
    const d = damaged('D-A', '5', p);
    await send(emp1.token, tk.id, [d]);
    const other = await send(emp2.token, tk.id, [
      { id: eid(), kind: 'void', voidsId: d.id, scannedAt: NOW },
    ]);
    expect(other.status).toBe(404); // emp2 غير مسند فالمهمة كأنها غير موجودة. emp2 is not assigned, so the task looks absent.
    const v = await send(emp1.token, tk.id, [
      { id: eid(), kind: 'void', voidsId: d.id, scannedAt: NOW },
    ]);
    expect(v.body.data[0].status).toBe('created');
    expect((await results(tk.id)).meta.summary.damagedQuantity).toBe('0');
    const again = await send(emp1.token, tk.id, [
      { id: eid(), kind: 'void', voidsId: d.id, scannedAt: NOW },
    ]);
    expect(again.body.data[0]).toMatchObject({ status: 'rejected', code: 'ALREADY_VOIDED' });
  });

  it('another assignee cannot void your damaged record', async () => {
    const tk0 = await mk(managerA.token, { assigneeIds: [emp1.id, emp2.id] });
    const st = await as(managerA.token).post(`/tasks/${tk0.id}/start`, { version: tk0.version });
    expect(st.status).toBe(200);
    const p = await photo(emp1.token);
    const d = damaged('D-A', '5', p);
    await send(emp1.token, tk0.id, [d]);
    const res = await send(emp2.token, tk0.id, [
      { id: eid(), kind: 'void', voidsId: d.id, scannedAt: NOW },
    ]);
    expect(res.body.data[0]).toMatchObject({ status: 'rejected', code: 'VOID_TARGET_NOT_FOUND' });
  });

  it('rejects a missing photo (400), a wrong-purpose photo, another user’s photo and an unknown file', async () => {
    const tk = await running('');
    const bad = await send(emp1.token, tk.id, [
      { id: eid(), kind: 'damaged', barcode: 'D-A', quantity: '1', scannedAt: NOW },
    ]);
    expect(bad.status).toBe(400);
    const wrong = await photo(emp1.token, 'item_photo');
    const mine = await photo(emp1.token);
    const theirs = await photo(adminAu.token);
    void mine;
    const r1 = await send(emp1.token, tk.id, [damaged('D-A', '1', wrong)]);
    expect(r1.body.data[0]).toMatchObject({ status: 'rejected', code: 'INVALID_PHOTO' });
    const r2 = await send(emp1.token, tk.id, [
      damaged('D-A', '1', '00000000-0000-7000-8000-00000000ffff'),
    ]);
    expect(r2.body.data[0]).toMatchObject({ status: 'rejected', code: 'INVALID_PHOTO' });
    const r3 = await send(emp1.token, tk.id, [damaged('D-A', '1', theirs)]);
    expect(r3.body.data[0]).toMatchObject({ status: 'rejected', code: 'INVALID_PHOTO' });
  });

  it('an item under another reviewer’s recount can still be reported damaged, and an unknown barcode is flagged', async () => {
    const tk = await running('');
    const itemId = await withTenant(
      t.db,
      { companyId: coA },
      async ({ trx }) =>
        (
          await trx
            .selectFrom('items')
            .select('id')
            .where('barcode', '=', 'D-B')
            .executeTakeFirstOrThrow()
        ).id,
    );
    await withTenant(t.db, { companyId: coA }, async ({ trx }) => {
      await trx
        .insertInto('audit_recounts')
        .values({
          id: eid(),
          company_id: coA,
          task_id: tk.id,
          item_id: itemId,
          round: 2,
          assignee_id: managerA.id,
          requested_by: managerA.id,
        })
        .execute();
    });
    const p = await photo(emp1.token);
    const res = await send(emp1.token, tk.id, [damaged('D-B', '1', p), damaged('NOPE-D', '1', p)]);
    expect(res.body.data[0]).toMatchObject({ status: 'created', unknownItem: false });
    expect(res.body.data[1]).toMatchObject({ status: 'created', unknownItem: true });
    const round = await withTenant(
      t.db,
      { companyId: coA },
      async ({ trx }) =>
        (
          await trx
            .selectFrom('audit_records')
            .select('round')
            .where('id', '=', res.body.data[0].id)
            .executeTakeFirstOrThrow()
        ).round,
    );
    expect(round).toBe(1);
  });

  it('after the task is closed the frozen results still show the damaged quantity', async () => {
    const tk = await running('barcode,quantity\nD-A,4\n');
    const p = await photo(emp1.token);
    await send(emp1.token, tk.id, [count('D-A', '4'), damaged('D-A', '2', p)]);
    const fresh = (await as(managerA.token).get(`/tasks/${tk.id}`)).body.data as Task;
    const closed = await request(app)
      .post(`/api/v1/tasks/${tk.id}/close`)
      .set('Authorization', `Bearer ${managerA.token}`)
      .set('Idempotency-Key', `damaged-close-${tk.id}`)
      .send({ version: fresh.version, acknowledgeFlagged: true });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const out = await results(tk.id);
    expect(out.data.find((r) => r.barcode === 'D-A')).toMatchObject({ counted: '4', damaged: '2' });
    expect(out.meta.summary.damagedQuantity).toBe('2');
  });

  it('a replay is a duplicate; the same id with another photo is rejected', async () => {
    const tk = await running('');
    const p = await photo(emp1.token);
    const q = await photo(emp1.token);
    const d = damaged('D-A', '1', p);
    expect((await send(emp1.token, tk.id, [d])).body.data[0].status).toBe('created');
    expect((await send(emp1.token, tk.id, [d])).body.data[0].status).toBe('duplicate');
    const swapped = await send(emp1.token, tk.id, [{ ...d, photoFileId: q }]);
    expect(swapped.body.data[0]).toMatchObject({
      status: 'rejected',
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });

  it('does not touch the count, the recount rounds or the lookup totals', async () => {
    const tk = await running('barcode,quantity\nD-A,10\n');
    const p = await photo(emp1.token);
    await send(emp1.token, tk.id, [count('D-A', '3'), damaged('D-A', '9', p)]);
    const lk = await as(emp1.token).get(`/tasks/${tk.id}/lookup/D-A`);
    expect(lk.body.data.mine.entries).toBe(1);
    expect(Number(lk.body.data.mine.baseQuantity)).toBe(3);
  });

  it('the log lists damaged records with their photo and the kind filter works', async () => {
    const tk = await running('');
    const p = await photo(emp1.token);
    await send(emp1.token, tk.id, [count('D-A', '1'), damaged('D-A', '2', p)]);
    const all = await as(emp1.token).get(`/tasks/${tk.id}/scans`);
    expect(all.body.data.map((r: { kind: string }) => r.kind).sort()).toEqual(['count', 'damaged']);
    const only = await as(emp1.token).get(`/tasks/${tk.id}/scans?kind=damaged`);
    expect(only.body.data).toHaveLength(1);
    expect(only.body.data[0]).toMatchObject({ kind: 'damaged', photoFileId: p });
  });

  it('exports the damaged column', async () => {
    const tk = await running('barcode,quantity\nD-A,10\n');
    const p = await photo(emp1.token);
    await send(emp1.token, tk.id, [count('D-A', '8'), damaged('D-A', '2', p)]);
    const csv = await request(app)
      .get(`/api/v1/tasks/${tk.id}/results/export`)
      .set('Authorization', `Bearer ${managerA.token}`);
    const lines = csv.text.replace('\uFEFF', '').trim().split('\r\n');
    expect(lines[0]).toMatch(/,round,damaged$/);
    expect(lines.find((l) => l.startsWith('D-A,'))).toMatch(/,2$/);
  });

  it('does not leak between companies', async () => {
    const tk = await running('');
    const p = await photo(emp1.token);
    await send(emp1.token, tk.id, [damaged('D-A', '1', p)]);
    expect((await as(adminBu.token).get(`/tasks/${tk.id}/scans?kind=damaged`)).status).toBe(404);
    const b = await mkB();
    const res = await send(adminBu.token, b, [damaged('D-A', '1', p)]);
    expect(res.body.data[0]).toMatchObject({ status: 'rejected', code: 'INVALID_PHOTO' });
  });

  it('the database refuses a damaged row without a photo and a count with one', async () => {
    const tk = await running('');
    const p = await photo(emp1.token);
    const insert = (over: Record<string, unknown>) =>
      withTenant(t.db, { companyId: coA }, async ({ trx }) => {
        await trx
          .insertInto('audit_records')
          .values({
            id: eid(),
            company_id: coA,
            task_id: tk.id,
            user_id: emp1.id,
            kind: 'damaged',
            barcode: 'D-A',
            quantity: '1',
            base_quantity: '1',
            scanned_at: new Date(),
            ...over,
          } as never)
          .execute();
      });
    await expect(insert({ photo_file_id: null })).rejects.toThrow();
    await expect(insert({ kind: 'count', photo_file_id: p })).rejects.toThrow();
  });
});
