import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Permission } from '@inventory/shared';
import { createApp } from '../../app';
import { withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

// مصفوفة الجرد الأعمى: مهمة عمياء/عادية × عدّاد بلا read_all/مشرف به/فاعل بصلاحية فعل وحدها.
// لا يصل العدّادَ رصيدٌ نظري ولا فرق في أي مسار، وأفعال الإشراف تشترط read_all مع صلاحية الفعل.
// Blind-count matrix: blind/open task × counter without read_all / supervisor with it / actor holding
// only an action permission. No theoretical balance or variance reaches the counter on any route, and
// supervisor actions require read_all alongside the action permission.

const PASSWORD = 'correct-horse-battery-9';
let t: TestDb;
let app: ReturnType<typeof createApp>;
let coA: string;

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
});

type User = { token: string; id: string };
let admin: User;
let sup: User;
let counter: User;
let counter2: User;
let creator: User;
let recountOnly: User;
let approverOnly: User;
let closerOnly: User;
let auditorNoAll: User;
let auditorAll: User;
let whMain: string;
let item1: string;
let reasonId: string;

// كمية نظرية مميزة لا تظهر مصادفة: أي ظهور لها في استجابة العدّاد تسريب. A distinctive theoretical
// quantity that cannot appear by chance: any sighting in a counter response is a leak.
const THEORETICAL = '76543.21';
const TOLERANCE = '7.77';
const NOTES = 'تعليمات للعدّاد: عدّ الرف العلوي أولاً';
const CLOSING_SECRET = 'closing-secret-note';

let seq = 70000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const count = (barcode: string, quantity: string) => ({
  id: eid(),
  kind: 'count',
  barcode,
  quantity,
  scannedAt: '2026-12-01T10:00:00+03:00',
});

type Task = { id: string; version: number } & Record<string, unknown>;
const mkTask = async (token: string, blind: boolean, extra: Record<string, unknown> = {}) => {
  const res = await as(token).post('/tasks', {
    title: blind ? 'جرد أعمى' : 'جرد عادي',
    warehouseId: whMain,
    assigneeIds: [counter.id, counter2.id],
    blindCount: blind,
    tolerancePct: TOLERANCE,
    notes: NOTES,
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as Task;
};
const upload = async (id: string) => {
  const res = await request(app)
    .post(`/api/v1/tasks/${id}/balances?mode=apply`)
    .set('Authorization', `Bearer ${sup.token}`)
    .set('Content-Type', 'text/csv')
    .send(`barcode,quantity\nBL-1,${THEORETICAL}\nBL-2,12345.67\n`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const fresh = async (id: string): Promise<Task> =>
  (await as(sup.token).get(`/tasks/${id}`)).body.data;
// مهمة جارية بلقطة رصيد، والعدّاد عدّ BL-1 ثلاثاً. A running task with a snapshot; the counter counted 3 of BL-1.
const running = async (blind: boolean): Promise<Task> => {
  const tk = await mkTask(sup.token, blind);
  await upload(tk.id);
  const st = await as(sup.token).post(`/tasks/${tk.id}/start`, {
    version: (await fresh(tk.id)).version,
  });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  const scan = await as(counter.token).post(`/tasks/${tk.id}/scans`, {
    events: [count('BL-1', '3')],
  });
  expect(scan.status, JSON.stringify(scan.body)).toBe(200);
  return st.body.data as Task;
};
const keysOf = (o: object): string[] => Object.keys(o).sort();
const allKeys = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v !== null && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      allKeys(x, out);
    }
  return out;
};
const BALANCE_KEYS = [
  'theoretical',
  'theoreticalQuantity',
  'difference',
  'differencePct',
  'variance',
  'balance',
  'expectedQuantity',
  'systemBalance',
];
const expectNoBalance = (body: unknown) => {
  const keys = allKeys(body);
  for (const k of BALANCE_KEYS) expect(keys.has(k), k).toBe(false);
  expect(JSON.stringify(body)).not.toContain('76543');
};

let thresholdSet = false;
const setThreshold = async (threshold: string | null) => {
  expect((await as(admin.token).put('/variance/settings', { threshold })).status).toBe(200);
  thresholdSet = threshold !== null;
};

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Blind A', 'blind-a');
  admin = await makeUser(coA, 'blind-a', 'admin', null);
  sup = await makeUser(coA, 'blind-a', 'sup', [
    'inventory.task.read',
    'inventory.task.read_all',
    'inventory.task.create',
    'inventory.task.update',
    'inventory.task.start',
    'inventory.task.cancel',
    'inventory.task.balances',
    'inventory.task.scan',
    'inventory.task.recount',
    'inventory.task.close',
    'inventory.task.approve_variance',
  ]);
  counter = await makeUser(coA, 'blind-a', 'counter', [
    'inventory.task.read',
    'inventory.task.scan',
  ]);
  counter2 = await makeUser(coA, 'blind-a', 'counter2', [
    'inventory.task.read',
    'inventory.task.scan',
  ]);
  creator = await makeUser(coA, 'blind-a', 'creator', [
    'inventory.task.read',
    'inventory.task.create',
    'inventory.task.update',
    'inventory.task.start',
    'inventory.task.cancel',
  ]);
  recountOnly = await makeUser(coA, 'blind-a', 'recount-only', [
    'inventory.task.read',
    'inventory.task.recount',
  ]);
  approverOnly = await makeUser(coA, 'blind-a', 'approver-only', [
    'inventory.task.read',
    'inventory.task.approve_variance',
  ]);
  closerOnly = await makeUser(coA, 'blind-a', 'closer-only', [
    'inventory.task.read',
    'inventory.task.close',
  ]);
  auditorNoAll = await makeUser(coA, 'blind-a', 'auditor-noall', ['identity.audit.read']);
  auditorAll = await makeUser(coA, 'blind-a', 'auditor-all', [
    'identity.audit.read',
    'inventory.task.read',
    'inventory.task.read_all',
  ]);
  whMain = (await as(admin.token).post('/warehouses', { code: 'MAIN', name: 'Main' })).body.data
    .id as string;
  item1 = (await as(admin.token).post('/items', { barcode: 'BL-1', name: 'زعفران', price: '10' }))
    .body.data.id as string;
  await as(admin.token).post('/items', { barcode: 'BL-2', name: 'صنف ثانٍ' });
  reasonId = (await as(admin.token).post('/variance/reasons', { name: 'تلف' })).body.data
    .id as string;
});
afterEach(async () => {
  if (thresholdSet) await setThreshold(null);
});
afterAll(async () => {
  await t.cleanup();
});

describe('blind count API', () => {
  it('list, detail and summary null the balance fields for a counter on a blind task only', async () => {
    const blind = await running(true);
    const open = await running(false);

    const list = (await as(counter.token).get('/tasks?pageSize=100')).body.data as Task[];
    const blindRow = list.find((x) => x.id === blind.id)!;
    expect(blindRow).toMatchObject({
      blindCount: true,
      balancesCount: null,
      balancesUploadedAt: null,
      tolerancePct: null,
      closingNote: null,
      notes: NOTES,
    });
    expect(list.find((x) => x.id === open.id)).toMatchObject({
      blindCount: false,
      balancesCount: 2,
      tolerancePct: TOLERANCE,
      notes: NOTES,
    });
    expect(JSON.stringify(blindRow)).not.toContain(TOLERANCE);

    const detail = (await as(counter.token).get(`/tasks/${blind.id}`)).body.data as Task;
    expect(detail).toMatchObject({
      balancesCount: null,
      balancesUploadedAt: null,
      tolerancePct: null,
      closingNote: null,
      notes: NOTES,
    });
    expectNoBalance(detail);
    // المشرف يرى القيم كاملة في المهمة العمياء نفسها. The supervisor sees full values on the same blind task.
    expect(await fresh(blind.id)).toMatchObject({ balancesCount: 2, tolerancePct: TOLERANCE });
    expect((await fresh(blind.id)).balancesUploadedAt).toBeTruthy();
    expect((await as(counter.token).get(`/tasks/${open.id}`)).body.data).toMatchObject({
      balancesCount: 2,
      tolerancePct: TOLERANCE,
    });

    const mine = (await as(counter.token).get('/tasks/summary')).body.data.inProgress as Task[];
    expect(mine.find((x) => x.id === blind.id)).toMatchObject({
      balancesCount: null,
      countedItems: null,
    });
    expect(mine.find((x) => x.id === open.id)).toMatchObject({ balancesCount: 2, countedItems: 1 });
    const supSum = (await as(sup.token).get('/tasks/summary')).body.data.inProgress as Task[];
    expect(supSum.find((x) => x.id === blind.id)).toMatchObject({
      balancesCount: 2,
      countedItems: 1,
    });
  });

  it('create, update, start and cancel responses are redacted without read_all', async () => {
    const created = await mkTask(creator.token, true);
    expect(created).toMatchObject({
      balancesCount: null,
      balancesUploadedAt: null,
      tolerancePct: null,
      closingNote: null,
      notes: NOTES,
    });
    // القيمة محفوظة فعلاً؛ الإخفاء في الاستجابة فقط. The value is stored; only the response hides it.
    expect(await fresh(created.id)).toMatchObject({ balancesCount: 0, tolerancePct: TOLERANCE });

    const patched = await as(creator.token).patch(`/tasks/${created.id}`, {
      version: created.version,
      title: 'جرد أعمى معدَّل',
    });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body.data).toMatchObject({ balancesCount: null, tolerancePct: null });

    const started = await as(creator.token).post(`/tasks/${created.id}/start`, {
      version: patched.body.data.version,
    });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.data).toMatchObject({
      status: 'in_progress',
      balancesCount: null,
      tolerancePct: null,
    });

    const draft = await mkTask(creator.token, true);
    const cancelled = await as(creator.token).post(`/tasks/${draft.id}/cancel`, {
      version: draft.version,
    });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body.data).toMatchObject({
      status: 'cancelled',
      balancesCount: null,
      tolerancePct: null,
    });

    // مهمة عادية من المنشئ نفسه: لا إخفاء. An open task from the same creator: nothing hidden.
    expect(await mkTask(creator.token, false)).toMatchObject({
      balancesCount: 0,
      tolerancePct: TOLERANCE,
    });
  });

  it('balances are 403 BLIND_COUNT for the counter on a blind task, open otherwise', async () => {
    const blind = await running(true);
    const open = await running(false);
    const denied = await as(counter.token).get(`/tasks/${blind.id}/balances`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('BLIND_COUNT');
    const supView = await as(sup.token).get(`/tasks/${blind.id}/balances`);
    expect(supView.status).toBe(200);
    expect(JSON.stringify(supView.body)).toContain(THEORETICAL);
    expect((await as(counter.token).get(`/tasks/${open.id}/balances`)).status).toBe(200);
  });

  it('lookup, item-search, scans and my-recounts carry exact keys and no balance', async () => {
    const blind = await running(true);

    const lookup = (await as(counter.token).get(`/tasks/${blind.id}/lookup/BL-1`)).body.data;
    expect(keysOf(lookup)).toEqual(
      ['barcode', 'found', 'item', 'matchedUnit', 'mine', 'outOfScope', 'restricted'].sort(),
    );
    expect(keysOf(lookup.item)).toEqual(['baseUnit', 'id', 'name', 'sku', 'units'].sort());
    expect(keysOf(lookup.mine)).toEqual(['baseQuantity', 'entries'].sort());
    expect(lookup.mine).toEqual({ entries: 1, baseQuantity: '3.000000' });
    expectNoBalance(lookup);

    const hits = (await as(counter.token).get(`/tasks/${blind.id}/item-search?q=زعفران`)).body.data;
    expect(hits).toHaveLength(1);
    expect(keysOf(hits[0])).toEqual(['barcode', 'baseUnit', 'id', 'name', 'sku'].sort());
    expectNoBalance(hits);

    const scans = (await as(counter.token).get(`/tasks/${blind.id}/scans`)).body.data;
    expect(scans).toHaveLength(1);
    expect(keysOf(scans[0])).toEqual(
      [
        'barcode',
        'baseQuantity',
        'id',
        'itemId',
        'itemName',
        'kind',
        'locationCode',
        'note',
        'photoFileId',
        'quantity',
        'receivedAt',
        'scannedAt',
        'unitName',
        'userId',
        'userName',
        'voided',
        'voidsId',
      ].sort(),
    );
    expectNoBalance(scans);

    const asked = await as(sup.token).post(`/tasks/${blind.id}/recounts`, {
      itemIds: [item1],
      assigneeId: counter2.id,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const mine = (await as(counter2.token).get(`/tasks/${blind.id}/my-recounts`)).body.data;
    expect(mine).toHaveLength(1);
    expect(keysOf(mine[0])).toEqual(['barcode', 'itemId', 'name', 'round'].sort());
    expectNoBalance(mine);
    // حدّ مقبول موثق: restricted يخبر العدّاد الأول أن الصنف قيد إعادة عدّ لغيره (بلا أي رقم).
    // Accepted documented limit: restricted tells the first counter the item is under recount by another (no number).
    const again = (await as(counter.token).get(`/tasks/${blind.id}/lookup/BL-1`)).body.data;
    expect(again.restricted).toBe(true);
    expectNoBalance(again);
  });

  it('results and exports are 403 for the counter on blind and open tasks alike', async () => {
    const blind = await running(true);
    const open = await running(false);
    for (const tk of [blind, open]) {
      for (const path of [
        `/tasks/${tk.id}/results`,
        `/tasks/${tk.id}/results/export`,
        `/tasks/${tk.id}/results/unknown`,
        `/tasks/${tk.id}/reconciliation/export`,
        `/tasks/${tk.id}/variance-approvals`,
        `/tasks/${tk.id}/recounts`,
      ]) {
        const res = await as(counter.token).get(path);
        expect(res.status, path).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain('76543');
      }
      expect((await as(sup.token).get(`/tasks/${tk.id}/results`)).status).toBe(200);
      expect((await as(sup.token).get(`/tasks/${tk.id}/results/export`)).status).toBe(200);
    }
  });

  it('recount, variance approval and close need read_all with the action permission', async () => {
    const blind = await running(true);

    const recountDenied = await as(recountOnly.token).post(`/tasks/${blind.id}/recounts`, {
      itemIds: [item1],
      assigneeId: counter2.id,
    });
    expect(recountDenied.status).toBe(403);
    expect(recountDenied.body.error.details.missing).toContain('inventory.task.read_all');
    const recountOk = await as(sup.token).post(`/tasks/${blind.id}/recounts`, {
      itemIds: [item1],
      assigneeId: counter2.id,
    });
    expect(recountOk.status, JSON.stringify(recountOk.body)).toBe(200);
    expect(recountOk.body.data).toEqual([{ itemId: item1, status: 'created', round: 2 }]);

    // مهمة ثانية للاعتماد والإغلاق (إعادة العدّ المعلقة تمنع إغلاق الأولى).
    // A second task for approval and close (the pending recount blocks closing the first).
    const tk = await running(true);
    await setThreshold('20');
    const approveDenied = await as(approverOnly.token).post(`/tasks/${tk.id}/variance-approvals`, {
      itemId: item1,
      reasonId,
    });
    expect(approveDenied.status).toBe(403);
    expect(approveDenied.body.error.details.missing).toContain('inventory.task.read_all');
    const approveOk = await as(sup.token).post(`/tasks/${tk.id}/variance-approvals`, {
      itemId: item1,
      reasonId,
    });
    expect(approveOk.status, JSON.stringify(approveOk.body)).toBe(200);
    expect(approveOk.body.data).toMatchObject({ approved: true, difference: '-76540.21' });

    const closeBody = {
      version: (await fresh(tk.id)).version,
      acknowledgeFlagged: true,
      note: CLOSING_SECRET,
    };
    const closeDenied = await request(app)
      .post(`/api/v1/tasks/${tk.id}/close`)
      .set('Authorization', `Bearer ${closerOnly.token}`)
      .set('Idempotency-Key', 'blind-close-denied')
      .send(closeBody);
    expect(closeDenied.status).toBe(403);
    expect(closeDenied.body.error.details.missing).toContain('inventory.task.read_all');

    const closed = await request(app)
      .post(`/api/v1/tasks/${tk.id}/close`)
      .set('Authorization', `Bearer ${sup.token}`)
      .set('Idempotency-Key', 'blind-close-ok')
      .send(closeBody);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.data).toMatchObject({
      status: 'closed',
      balancesCount: 2,
      tolerancePct: TOLERANCE,
      closingNote: CLOSING_SECRET,
    });

    // بعد الإغلاق تبقى ملاحظة الإغلاق والرصيد مخفيين عن العدّاد. After close the closing note and balance stay hidden from the counter.
    const detail = (await as(counter.token).get(`/tasks/${tk.id}`)).body.data as Task;
    expect(detail).toMatchObject({
      status: 'closed',
      balancesCount: null,
      balancesUploadedAt: null,
      tolerancePct: null,
      closingNote: null,
      notes: NOTES,
    });
    expect(JSON.stringify(detail)).not.toContain(CLOSING_SECRET);
    expectNoBalance(detail);
  });

  it('audit log details are redacted without read_all and full with it', async () => {
    const tk = await running(true);
    await setThreshold('20');
    expect(
      (await as(sup.token).post(`/tasks/${tk.id}/variance-approvals`, { itemId: item1, reasonId }))
        .status,
    ).toBe(200);
    expect((await as(sup.token).get(`/tasks/${tk.id}/results/export`)).status).toBe(200);
    const closed = await request(app)
      .post(`/api/v1/tasks/${tk.id}/close`)
      .set('Authorization', `Bearer ${sup.token}`)
      .set('Idempotency-Key', 'blind-audit-close')
      .send({ version: (await fresh(tk.id)).version, acknowledgeFlagged: true });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);

    const other = await running(true);
    expect(
      (
        await as(sup.token).post(`/tasks/${other.id}/recounts`, {
          itemIds: [item1],
          assigneeId: counter2.id,
        })
      ).status,
    ).toBe(200);

    type Entry = { action: string; details: Record<string, unknown> };
    const log = async (token: string, entityId: string): Promise<Entry[]> => {
      const res = await as(token).get(`/audit-log?pageSize=100&entityId=${entityId}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data as Entry[];
    };
    const REDACTED = ['difference', 'value', 'flagged', 'acknowledgedFlagged', 'items', 'rows'];

    const redacted = await log(auditorNoAll.token, tk.id);
    expect(redacted.map((e) => e.action).sort()).toEqual([
      'task.close',
      'task.export',
      'task.start',
      'task.variance_approve',
    ]);
    for (const e of redacted)
      for (const k of REDACTED) expect(e.details, `${e.action}.${k}`).not.toHaveProperty(k);
    // يبقى السجل مفيداً: رقم المهمة والصنف والسبب. The log stays useful: task number, item and reason.
    const approve = redacted.find((e) => e.action === 'task.variance_approve')!;
    expect(approve.details).toMatchObject({ itemId: item1, reasonId });
    expect(approve.details.taskNo).toBeTruthy();
    expect(JSON.stringify(redacted)).not.toContain('76540');

    const full = await log(auditorAll.token, tk.id);
    expect(full.find((e) => e.action === 'task.variance_approve')!.details).toMatchObject({
      difference: '-76540.21',
      value: '765402.1',
    });
    expect(full.find((e) => e.action === 'task.close')!.details).toMatchObject({
      items: 2,
      flagged: 2,
      acknowledgedFlagged: true,
    });
    expect(full.find((e) => e.action === 'task.export')!.details).toMatchObject({ rows: 2 });

    const recountRedacted = await log(auditorNoAll.token, other.id);
    const recount = recountRedacted.find((e) => e.action === 'task.recount')!;
    expect(recount.details).not.toHaveProperty('items');
    expect(recount.details).toMatchObject({ assigneeId: counter2.id });
    const recountFull = await log(auditorAll.token, other.id);
    expect(recountFull.find((e) => e.action === 'task.recount')!.details).toMatchObject({
      items: 1,
    });
  });

  it('unlinked or all-zero balances never read as a match and block close/export', async () => {
    // بلا لقطة مربوطة أصلاً: عدّ فعلي، فلا إغلاق ولا تصدير، والحالة زيادة لا «مطابق».
    // No snapshot linked at all: real counts, so no close and no export, and status is over, never "match".
    const unlinked = await mkTask(sup.token, false);
    await as(sup.token).post(`/tasks/${unlinked.id}/start`, {
      version: (await fresh(unlinked.id)).version,
    });
    await as(counter.token).post(`/tasks/${unlinked.id}/scans`, { events: [count('BL-1', '3')] });
    const res = await as(sup.token).get(`/tasks/${unlinked.id}/results`);
    expect(res.status).toBe(200);
    expect(res.body.meta).toMatchObject({ balancesLinked: false, balancesAllZero: false });
    expect(res.body.data[0]).toMatchObject({ theoretical: '0', counted: '3', status: 'over' });
    const exp = await as(sup.token).get(`/tasks/${unlinked.id}/results/export`);
    expect(exp.status).toBe(409);
    expect(exp.body.error.code).toBe('BALANCES_NOT_LINKED');
    const close = await request(app)
      .post(`/api/v1/tasks/${unlinked.id}/close`)
      .set('Authorization', `Bearer ${sup.token}`)
      .set('Idempotency-Key', 'unlinked-close')
      .send({ version: (await fresh(unlinked.id)).version, acknowledgeFlagged: true });
    expect(close.status).toBe(409);
    expect(close.body.error.code).toBe('BALANCES_NOT_LINKED');

    // لقطة مربوطة كلها أصفار: تحذير صريح، تصدير حيّ ممنوع، إغلاق بإقرار واعٍ ثم تصدير مسموح.
    // A linked all-zero snapshot: explicit warning, live export refused, acknowledged close then export allowed.
    const zero = await mkTask(sup.token, false);
    const up = await request(app)
      .post(`/api/v1/tasks/${zero.id}/balances?mode=apply`)
      .set('Authorization', `Bearer ${sup.token}`)
      .set('Content-Type', 'text/csv')
      .send('barcode,quantity\nBL-1,0\nBL-2,0\n');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    await as(sup.token).post(`/tasks/${zero.id}/start`, {
      version: (await fresh(zero.id)).version,
    });
    await as(counter.token).post(`/tasks/${zero.id}/scans`, { events: [count('BL-1', '3')] });
    const zres = await as(sup.token).get(`/tasks/${zero.id}/results`);
    expect(zres.body.meta).toMatchObject({ balancesLinked: true, balancesAllZero: true });
    const zexp = await as(sup.token).get(`/tasks/${zero.id}/results/export`);
    expect(zexp.status).toBe(409);
    expect(zexp.body.error.code).toBe('BALANCES_ALL_ZERO');
    const noAck = await request(app)
      .post(`/api/v1/tasks/${zero.id}/close`)
      .set('Authorization', `Bearer ${sup.token}`)
      .set('Idempotency-Key', 'zero-close-noack')
      .send({ version: (await fresh(zero.id)).version, acknowledgeFlagged: false });
    expect(noAck.status).toBe(409);
    expect(noAck.body.error.details).toMatchObject({ balancesAllZero: true });
    const ack = await request(app)
      .post(`/api/v1/tasks/${zero.id}/close`)
      .set('Authorization', `Bearer ${sup.token}`)
      .set('Idempotency-Key', 'zero-close-ack')
      .send({ version: (await fresh(zero.id)).version, acknowledgeFlagged: true });
    expect(ack.status, JSON.stringify(ack.body)).toBe(200);
    expect((await as(sup.token).get(`/tasks/${zero.id}/results/export`)).status).toBe(200);
  });
});
