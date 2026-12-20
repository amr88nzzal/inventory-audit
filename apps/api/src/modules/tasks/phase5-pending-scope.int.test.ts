import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Permission } from '@inventory/shared';
import { createApp } from '../../app';
import { withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { readXlsx } from '../../xlsx';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

// المرحلة 5: Pending موسّع بسياق العدّ والتقاط تلقائي وحقن موثق، ونطاق مواقع/أصناف،
// وملخص تقدم (unknownPending/scopeItemsCount) دون تسريب رصيد للعدّاد الأعمى.
// Phase 5: expanded pending with count context, auto-capture and documented injection,
// location/item scope, and progress summary (unknownPending/scopeItemsCount) with no
// balance leaking to a blind counter.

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
});

let adminA: { token: string; id: string };
let adminB: { token: string; id: string };
let emp: { token: string; id: string };
let wh: string;
let wh2: string;
let loc1: string;
let loc2: string;
let locOther: string;
let itemIn: string;
let itemOut: string;
let itemPack: string;
let itemPack2: string;

let seq = 70000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const ev = (barcode: string, extra: object = {}) => ({
  id: eid(),
  kind: 'count',
  barcode,
  quantity: '1',
  scannedAt: '2026-12-19T10:00:00+03:00',
  ...extra,
});
const scan = (tid: string, e: object) => as(emp.token).post(`/tasks/${tid}/scans`, { events: [e] });

const mkTask = async (body: object = {}, start = true) => {
  const r = await as(adminA.token).post('/tasks', {
    title: 'مرحلة 5',
    warehouseId: wh,
    assigneeIds: [emp.id],
    ...body,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const tk = r.body.data as { id: string; version: number; taskNo: number };
  if (start) {
    const s = await as(adminA.token).post(`/tasks/${tk.id}/start`, { version: tk.version });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    tk.version = s.body.data.version as number;
  }
  return tk;
};

const pendingOf = async (barcode: string) => {
  const r = await as(adminA.token).get('/pending-items?pageSize=100');
  expect(r.status).toBe(200);
  return (r.body.data as Record<string, unknown>[]).filter((p) => p['barcode'] === barcode);
};
const resultsOf = async (tid: string) => {
  const r = await as(adminA.token).get(`/tasks/${tid}/results?pageSize=100`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as {
    data: { itemId: string; counted: string; barcode: string }[];
    meta: { summary: { unknownBarcodes: number } };
  };
};
const countedOf = async (tid: string, itemId: string): Promise<string | undefined> =>
  (await resultsOf(tid)).data.find((r) => r.itemId === itemId)?.counted;

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Phase5 A', 'phase5-a');
  coB = await seedCompany(t.db, 'Phase5 B', 'phase5-b');
  adminA = await makeUser(coA, 'phase5-a', 'admin', null);
  adminB = await makeUser(coB, 'phase5-b', 'admin', null);
  emp = await makeUser(coA, 'phase5-a', 'emp', [
    'inventory.task.read',
    'inventory.task.scan',
    'inventory.pending_item.create',
    'inventory.pending_item.read',
    'inventory.file.upload',
  ]);
  wh = (await as(adminA.token).post('/warehouses', { code: 'MAIN', name: 'Main' })).body.data
    .id as string;
  wh2 = (await as(adminA.token).post('/warehouses', { code: 'OTHER', name: 'Other' })).body.data
    .id as string;
  const mkLoc = async (warehouseId: string, code: string) =>
    (await as(adminA.token).post(`/warehouses/${warehouseId}/locations`, { code, name: code })).body
      .data.id as string;
  loc1 = await mkLoc(wh, 'L1');
  loc2 = await mkLoc(wh, 'L2');
  locOther = await mkLoc(wh2, 'LX');
  const mkItem = async (barcode: string) => {
    const r = await as(adminA.token).post('/items', { barcode, name: `صنف ${barcode}` });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data.id as string;
  };
  itemIn = await mkItem('P5-IN');
  itemOut = await mkItem('P5-OUT');
  itemPack = await mkItem('P5-PACK');
  itemPack2 = await mkItem('P5-PACK2');
});
afterAll(async () => {
  await t.cleanup();
});

describe('task scope locations/items', () => {
  it('stores and returns both lists in create, detail and list; empty means no restriction', async () => {
    const plain = await mkTask({}, false);
    expect(plain).toMatchObject({ scopeLocationIds: [], scopeItemIds: [] });
    const scoped = await mkTask(
      { scopeLocationIds: [loc1], scopeItemIds: [itemIn, itemOut] },
      false,
    );
    expect(scoped).toMatchObject({ scopeLocationIds: [loc1] });
    expect((scoped as unknown as { scopeItemIds: string[] }).scopeItemIds.sort()).toEqual(
      [itemIn, itemOut].sort(),
    );
    const detail = await as(adminA.token).get(`/tasks/${scoped.id}`);
    expect(detail.body.data.scopeLocationIds).toEqual([loc1]);
    const list = await as(adminA.token).get('/tasks?pageSize=100');
    const row = (list.body.data as { id: string; scopeLocationIds: string[] }[]).find(
      (x) => x.id === scoped.id,
    );
    expect(row?.scopeLocationIds).toEqual([loc1]);
  });

  it('validates scope locations (warehouse, active) and items (existing, active)', async () => {
    const badLoc = await as(adminA.token).post('/tasks', {
      title: 'x',
      warehouseId: wh,
      scopeLocationIds: [locOther],
    });
    expect(badLoc.status).toBe(422);
    expect(badLoc.body.error.code).toBe('INVALID_SCOPE_LOCATION');
    const badItem = await as(adminA.token).post('/tasks', {
      title: 'x',
      warehouseId: wh,
      scopeItemIds: [eid()],
    });
    expect(badItem.status).toBe(422);
    expect(badItem.body.error.code).toBe('INVALID_SCOPE_ITEM');
  });

  it('update sets and clears the scope in draft; after start it is refused', async () => {
    const d = await mkTask({}, false);
    const up = await as(adminA.token).patch(`/tasks/${d.id}`, {
      version: d.version,
      scopeLocationIds: [loc1, loc2],
      scopeItemIds: [itemIn],
    });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.data.scopeLocationIds.sort()).toEqual([loc1, loc2].sort());
    const clear = await as(adminA.token).patch(`/tasks/${d.id}`, {
      version: up.body.data.version,
      scopeLocationIds: null,
      scopeItemIds: [],
    });
    expect(clear.body.data).toMatchObject({ scopeLocationIds: [], scopeItemIds: [] });
    const started = await mkTask({ scopeLocationIds: [loc1] });
    const late = await as(adminA.token).patch(`/tasks/${started.id}`, {
      version: started.version,
      scopeLocationIds: [loc2],
    });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('TASK_NOT_EDITABLE');
  });

  it('scans: item outside the item list, location outside the list, and no location are refused', async () => {
    const tk = await mkTask({ scopeLocationIds: [loc1], scopeItemIds: [itemIn] });
    const ok = await scan(tk.id, ev('P5-IN', { quantity: '2', locationId: loc1 }));
    expect(ok.body.data[0]).toMatchObject({ status: 'created' });
    const outItem = await scan(tk.id, ev('P5-OUT', { locationId: loc1 }));
    expect(outItem.body.data[0]).toMatchObject({ status: 'rejected', code: 'ITEM_OUT_OF_SCOPE' });
    const outLoc = await scan(tk.id, ev('P5-IN', { locationId: loc2 }));
    expect(outLoc.body.data[0]).toMatchObject({
      status: 'rejected',
      code: 'LOCATION_OUT_OF_SCOPE',
    });
    const noLoc = await scan(tk.id, ev('P5-IN'));
    expect(noLoc.body.data[0]).toMatchObject({ status: 'rejected', code: 'LOCATION_OUT_OF_SCOPE' });
    const damaged = await scan(
      tk.id,
      ev('P5-IN', { kind: 'damaged', locationId: loc2, photoFileId: eid() }),
    );
    expect(damaged.body.data[0]).toMatchObject({
      status: 'rejected',
      code: 'LOCATION_OUT_OF_SCOPE',
    });
    // المجهول بموقع خارج النطاق يُرفض ولا يُلتقط. An unknown at an out-of-scope location is refused and not captured.
    const unknownOut = await scan(tk.id, ev('P5-UNK-OUT', { locationId: loc2 }));
    expect(unknownOut.body.data[0]).toMatchObject({
      status: 'rejected',
      code: 'LOCATION_OUT_OF_SCOPE',
    });
    expect(await pendingOf('P5-UNK-OUT')).toHaveLength(0);
    // lookup يعلم خارج النطاق. Lookup flags the out-of-list item.
    const look = await as(emp.token).get(`/tasks/${tk.id}/lookup/P5-OUT`);
    expect(look.body.data).toMatchObject({ found: true, outOfScope: true });
    const lookIn = await as(emp.token).get(`/tasks/${tk.id}/lookup/P5-IN`);
    expect(lookIn.body.data).toMatchObject({ found: true, outOfScope: false });
  });

  it('balances upload reports items outside the item list as line errors', async () => {
    const tk = await mkTask({ scopeItemIds: [itemIn] }, false);
    const res = await request(app)
      .post(`/api/v1/tasks/${tk.id}/balances?mode=preview`)
      .set('Authorization', `Bearer ${adminA.token}`)
      .set('Content-Type', 'text/csv')
      .send('barcode,quantity\nP5-IN,5\nP5-OUT,3\n');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.validRows).toBe(1);
    expect(res.body.data.errors.map((e: { code: string }) => e.code)).toEqual([
      'ITEM_OUT_OF_SCOPE',
    ]);
  });

  it('uncounted report stays from the snapshot but limited to in-scope items', async () => {
    const tk = await mkTask({}, false);
    const up = await request(app)
      .post(`/api/v1/tasks/${tk.id}/balances?mode=apply`)
      .set('Authorization', `Bearer ${adminA.token}`)
      .set('Content-Type', 'text/csv')
      .send('barcode,quantity\nP5-IN,5\nP5-OUT,3\n');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const detail = await as(adminA.token).get(`/tasks/${tk.id}`);
    const scoped = await as(adminA.token).patch(`/tasks/${tk.id}`, {
      version: detail.body.data.version,
      scopeItemIds: [itemIn],
    });
    expect(scoped.status, JSON.stringify(scoped.body)).toBe(200);
    await as(adminA.token).post(`/tasks/${tk.id}/start`, { version: scoped.body.data.version });
    const dl = await request(app)
      .get(`/api/v1/tasks/${tk.id}/reports/uncounted`)
      .set('Authorization', `Bearer ${adminA.token}`)
      .responseType('blob');
    expect(dl.status).toBe(200);
    const sheets = readXlsx(dl.body as Buffer);
    const text = JSON.stringify(sheets);
    expect(text).toContain('P5-IN');
    expect(text).not.toContain('P5-OUT');
  });
});

describe('pending capture, context and injection', () => {
  it('an unknown count is auto-captured with context, then linked and counted once', async () => {
    const tk = await mkTask({});
    const first = await scan(tk.id, ev('P5-UNK-1', { quantity: '7', locationId: loc1 }));
    expect(first.body.data[0]).toMatchObject({ status: 'created', unknownItem: true });
    const second = await scan(tk.id, ev('P5-UNK-1', { quantity: '3', locationId: loc1 }));
    expect(second.body.data[0]).toMatchObject({ status: 'created', unknownItem: true });
    const pendings = await pendingOf('P5-UNK-1');
    expect(pendings).toHaveLength(1);
    expect(pendings[0]).toMatchObject({
      name: 'P5-UNK-1',
      quantity: '7',
      taskId: tk.id,
      taskNo: tk.taskNo,
      locationId: loc1,
      locationCode: 'L1',
      status: 'pending',
    });
    expect(pendings[0]?.['createdByName']).toBeTruthy();
    const link = await as(adminA.token).post(`/pending-items/${pendings[0]?.['id']}/link`, {
      version: pendings[0]?.['version'],
      itemId: itemIn,
    });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    // السجلان المجهولان يُحتسبان بحلّ الباركود مرة واحدة، بلا حقن مضاعف.
    // Both unknown records count through barcode resolution once, with no doubling injection.
    expect(await countedOf(tk.id, itemIn)).toBe('10');
    expect((await resultsOf(tk.id)).meta.summary.unknownBarcodes).toBe(0);
  });

  it('manual registration enriches an auto-captured pending instead of duplicating it', async () => {
    const tk = await mkTask({});
    await scan(tk.id, ev('P5-UNK-2', { quantity: '4', locationId: loc2 }));
    const before = await pendingOf('P5-UNK-2');
    expect(before).toHaveLength(1);
    const enrich = await as(emp.token).post('/pending-items', {
      barcode: 'P5-UNK-2',
      name: 'مادة حقيقية',
      supplier: 'مورد س',
      category: 'فئة ص',
      accountNo: 'ACC-9',
      taskId: tk.id,
      locationId: loc2,
    });
    expect(enrich.status, JSON.stringify(enrich.body)).toBe(201);
    expect(enrich.body.data).toMatchObject({
      id: before[0]?.['id'],
      name: 'مادة حقيقية',
      supplier: 'مورد س',
      quantity: '4',
    });
    expect(await pendingOf('P5-UNK-2')).toHaveLength(1);
  });

  it('approve with task and quantity and no prior records injects exactly one documented count', async () => {
    const tk = await mkTask({});
    const created = await as(emp.token).post('/pending-items', {
      barcode: 'P5-UNK-3',
      name: 'مادة معتمدة',
      quantity: '5',
      unitName: 'كيلو',
      supplier: 'مورد أ',
      category: 'فئة ب',
      accountNo: 'ACC-3',
      taskId: tk.id,
      locationId: loc1,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const approve = await as(adminA.token).post(`/pending-items/${created.body.data.id}/approve`, {
      version: created.body.data.version,
    });
    expect(approve.status, JSON.stringify(approve.body)).toBe(200);
    const itemId = approve.body.meta.itemId as string;
    const item = await as(adminA.token).get(`/items/${itemId}`);
    expect(item.body.data).toMatchObject({
      supplier: 'مورد أ',
      category: 'فئة ب',
      accountNo: 'ACC-3',
      baseUnit: 'كيلو',
    });
    expect(await countedOf(tk.id, itemId)).toBe('5');
    const scans = await as(adminA.token).get(`/tasks/${tk.id}/scans?pageSize=100`);
    const injected = (scans.body.data as Record<string, unknown>[]).filter(
      (r) => r['barcode'] === 'P5-UNK-3',
    );
    expect(injected).toHaveLength(1);
    expect(String(injected[0]?.['note'])).toContain('Pending');
    expect(Number(injected[0]?.['quantity'])).toBe(5);
    expect(Number(injected[0]?.['baseQuantity'])).toBe(5);
    expect(injected[0]).toMatchObject({ locationCode: 'L1' });
  });

  it('linking as a pack unit ×24 injects base = quantity × factor', async () => {
    const tk = await mkTask({});
    const created = await as(emp.token).post('/pending-items', {
      barcode: 'P5-BOX-1',
      name: 'صندوق',
      quantity: '2',
      taskId: tk.id,
      locationId: loc1,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const link = await as(adminA.token).post(`/pending-items/${created.body.data.id}/link`, {
      version: created.body.data.version,
      itemId: itemPack,
      asPackUnit: { name: 'صندوق', factor: '24' },
    });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect(await countedOf(tk.id, itemPack)).toBe('48');
    const item = await as(adminA.token).get(`/items/${itemPack}`);
    expect(item.body.data.units).toEqual([
      expect.objectContaining({ name: 'صندوق', factor: '24', barcode: 'P5-BOX-1' }),
    ]);
    // باركود الوحدة صار معروفاً: مسحه يعدّ بالمعامل ولا يُلتقط معلّقاً.
    // The unit barcode is known now: scanning it counts by the factor and captures nothing.
    const again = await scan(tk.id, ev('P5-BOX-1', { quantity: '1', locationId: loc1 }));
    expect(again.body.data[0]).toMatchObject({ status: 'created', unknownItem: false });
    expect(await countedOf(tk.id, itemPack)).toBe('72');
    const pendings = await pendingOf('P5-BOX-1');
    expect(pendings.filter((p) => p['status'] === 'pending')).toHaveLength(0);
  });

  it('pack link with prior unknown records counts them by the factor, once', async () => {
    const tk = await mkTask({});
    await scan(tk.id, ev('P5-BOX-2', { quantity: '2', locationId: loc1 }));
    const pendings = await pendingOf('P5-BOX-2');
    expect(pendings).toHaveLength(1);
    const link = await as(adminA.token).post(`/pending-items/${pendings[0]?.['id']}/link`, {
      version: pendings[0]?.['version'],
      itemId: itemPack2,
      asPackUnit: { name: 'كرتون', factor: '24' },
    });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect(await countedOf(tk.id, itemPack2)).toBe('48');
    // قائمة القراءات تعرض الوحدة والأساسي بالمعامل لا الخام، كالنتائج تماماً.
    const scans = await as(adminA.token).get(`/tasks/${tk.id}/scans`);
    const row = scans.body.data.find((r: { barcode: string }) => r.barcode === 'P5-BOX-2');
    expect(row.unitName).toBe('كرتون');
    expect(Number(row.quantity)).toBe(2);
    expect(Number(row.baseQuantity)).toBe(48);
    expect(row.itemId).toBe(itemPack2);
  });

  it('a later factor change cannot move pre-link readings; new scans use the new factor', async () => {
    const itemRes = await as(adminA.token).post('/items', {
      barcode: 'P5-PACK3',
      name: 'صنف تجميد المعامل',
    });
    expect(itemRes.status, JSON.stringify(itemRes.body)).toBe(201);
    const itemId = itemRes.body.data.id as string;
    const tk = await mkTask({});
    // مجهول بكمية 2 قبل الربط، ثم يُربط كصندوق ×24 فيُحسب 48.
    // An unknown counted 2 before linking, then linked as a box ×24: counted 48.
    await scan(tk.id, ev('P5-BOX-3', { quantity: '2', locationId: loc1 }));
    const pendings = await pendingOf('P5-BOX-3');
    expect(pendings).toHaveLength(1);
    const link = await as(adminA.token).post(`/pending-items/${pendings[0]?.['id']}/link`, {
      version: pendings[0]?.['version'],
      itemId,
      asPackUnit: { name: 'صندوق', factor: '24' },
    });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect(await countedOf(tk.id, itemId)).toBe('48');
    // تغيير المعامل بعد الربط إلى 12: قراءة ما قبل الربط تبقى 48 في النتائج والعرض والتقرير.
    // Editing the factor to 12 after linking: the pre-link reading stays 48 in results,
    // the scans list and the readings report alike.
    const cur = (await as(adminA.token).get(`/items/${itemId}`)).body.data as {
      version: number;
      units: { id: string; name: string; factor: string; barcode: string | null }[];
    };
    const edit = await as(adminA.token).patch(`/items/${itemId}`, {
      version: cur.version,
      units: cur.units.map((u) => ({ id: u.id, name: u.name, factor: '12', barcode: u.barcode })),
    });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(await countedOf(tk.id, itemId)).toBe('48');
    const scans = await as(adminA.token).get(`/tasks/${tk.id}/scans`);
    const row = scans.body.data.find((r: { barcode: string }) => r.barcode === 'P5-BOX-3');
    expect(Number(row.baseQuantity)).toBe(48);
    const dl = await request(app)
      .get(`/api/v1/tasks/${tk.id}/reports/readings`)
      .set('Authorization', `Bearer ${adminA.token}`)
      .responseType('blob');
    expect(dl.status).toBe(200);
    const reportRow = readXlsx(dl.body as Buffer).find((r) => r.cells[0] === 'P5-BOX-3');
    expect(reportRow).toBeDefined();
    expect(Number(reportRow?.cells[7])).toBe(48);
    // مسح جديد بعد التغيير يُحسب بالمعامل الجديد ×12: 48 + 12 = 60.
    // A new scan after the edit counts by the new factor ×12: 48 + 12 = 60.
    const again = await scan(tk.id, ev('P5-BOX-3', { quantity: '1', locationId: loc1 }));
    expect(again.body.data[0]).toMatchObject({ status: 'created', unknownItem: false });
    expect(await countedOf(tk.id, itemId)).toBe('60');
  });

  it('manual context is validated: unassigned task is 404, foreign location is 422', async () => {
    const tk = await mkTask({ assigneeIds: [] }, false);
    const notAssigned = await as(emp.token).post('/pending-items', {
      barcode: 'P5-CTX-1',
      name: 'x',
      taskId: tk.id,
    });
    expect(notAssigned.status).toBe(404);
    const mine = await mkTask({});
    const badLoc = await as(emp.token).post('/pending-items', {
      barcode: 'P5-CTX-2',
      name: 'x',
      taskId: mine.id,
      locationId: locOther,
    });
    expect(badLoc.status).toBe(422);
    expect(badLoc.body.error.code).toBe('INVALID_LOCATION');
    // read_all يسجّل بسياق مهمة غير مسندة له. read_all may register with an unassigned task context.
    const byAdmin = await as(adminA.token).post('/pending-items', {
      barcode: 'P5-CTX-3',
      name: 'x',
      taskId: tk.id,
      locationId: loc1,
    });
    expect(byAdmin.status, JSON.stringify(byAdmin.body)).toBe(201);
  });

  it('a closed/cancelled task skips injection and documents it in the audit log', async () => {
    const tk = await mkTask({});
    const created = await as(emp.token).post('/pending-items', {
      barcode: 'P5-UNK-4',
      name: 'مادة ملغاة المهمة',
      quantity: '9',
      taskId: tk.id,
      locationId: loc1,
    });
    expect(created.status).toBe(201);
    const cancel = await as(adminA.token).post(`/tasks/${tk.id}/cancel`, { version: tk.version });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    const approve = await as(adminA.token).post(`/pending-items/${created.body.data.id}/approve`, {
      version: created.body.data.version,
    });
    expect(approve.status, JSON.stringify(approve.body)).toBe(200);
    const scans = await as(adminA.token).get(`/tasks/${tk.id}/scans?pageSize=100`);
    expect(
      (scans.body.data as Record<string, unknown>[]).filter((r) => r['barcode'] === 'P5-UNK-4'),
    ).toHaveLength(0);
    const audit = await as(adminA.token).get('/audit-log?pageSize=100');
    const entry = (audit.body.data as Record<string, unknown>[]).find(
      (a) => a['action'] === 'pending_item.approve' && a['entityId'] === created.body.data.id,
    );
    expect(entry?.['details']).toMatchObject({
      countInjected: false,
      countInjectionSkipped: 'task_closed_or_cancelled',
    });
  });
});

describe('summary, blind count and isolation', () => {
  it('blind counter sees unknownPending but no scopeItemsCount, progress or balance anywhere', async () => {
    const tk = await mkTask({ blindCount: true, scopeItemIds: [itemIn, itemOut] });
    await scan(tk.id, ev('P5-UNK-5', { quantity: '1' }));
    const empSummary = await as(emp.token).get('/tasks/summary');
    const mine = (empSummary.body.data.inProgress as Record<string, unknown>[]).find(
      (x) => x['id'] === tk.id,
    );
    expect(mine).toMatchObject({
      unknownPending: 1,
      scopeItemsCount: null,
      countedItems: null,
      balancesCount: null,
    });
    const adminSummary = await as(adminA.token).get('/tasks/summary');
    const theirs = (adminSummary.body.data.inProgress as Record<string, unknown>[]).find(
      (x) => x['id'] === tk.id,
    );
    expect(theirs).toMatchObject({ unknownPending: 1, scopeItemsCount: 2 });
    // لا رصيد ولا فرق في أي مفتاح يصل العدّاد (الملخص والمعلّقة).
    // No balance or variance key reaches the counter (summary and pending alike).
    const pendings = await as(emp.token).get('/pending-items?status=pending&pageSize=100');
    for (const payload of [JSON.stringify(mine), JSON.stringify(pendings.body.data)])
      for (const leak of ['theoretical', 'difference', 'balancesCount":1', 'variance'])
        expect(payload).not.toContain(leak);
  });

  it('company B cannot see company A scope or pending, nor scope its task to A ids', async () => {
    const tk = await mkTask({ scopeLocationIds: [loc1], scopeItemIds: [itemIn] });
    expect((await as(adminB.token).get(`/tasks/${tk.id}`)).status).toBe(404);
    const pendings = await pendingOf('P5-UNK-5');
    expect(pendings.length).toBeGreaterThan(0);
    expect((await as(adminB.token).get(`/pending-items/${pendings[0]?.['id']}`)).status).toBe(404);
    const whB = (await as(adminB.token).post('/warehouses', { code: 'B', name: 'B' })).body.data
      .id as string;
    const badItem = await as(adminB.token).post('/tasks', {
      title: 'x',
      warehouseId: whB,
      scopeItemIds: [itemIn],
    });
    expect(badItem.status).toBe(422);
    const badLoc = await as(adminB.token).post('/tasks', {
      title: 'x',
      warehouseId: whB,
      scopeLocationIds: [loc1],
    });
    expect(badLoc.status).toBe(422);
  });
});
