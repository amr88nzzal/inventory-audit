import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Permission } from '@inventory/shared';
import { createApp } from '../../app';
import { withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

// باركود وحدة التعبئة (دمج الجرد، المرحلة 2): فضاء باركود واحد داخل الشركة،
// هوية وحدة ثابتة، ومسح الصندوق ×24 يُحسب 24 في كل مسار.
// Pack-unit barcode (inventory merge, phase 2): one barcode namespace per company,
// stable unit identity, and scanning a ×24 box counts 24 on every path.

const PASSWORD = 'correct-horse-battery-9';
let t: TestDb;
let app: ReturnType<typeof createApp>;
let coA: string;
let coB: string;
let coC: string;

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
const csvPost = (token: string, url: string, csv: string) =>
  request(app)
    .post(`/api/v1${url}`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'text/csv')
    .send(csv);

type Unit = { id: string; name: string; factor: string; barcode: string | null };
type Item = {
  id: string;
  version: number;
  barcode: string;
  units: Unit[];
  matchedUnit?: { id: string; name: string; factor: string; barcode: string } | null;
} & Record<string, unknown>;

let adminA: { token: string; id: string };
let adminB: { token: string; id: string };
let adminC: { token: string; id: string };
let empA: { token: string; id: string };
let itemA: Item;
let boxUnit: Unit;
let taskId: string;
let seq = 80000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const ev = (barcode: string, quantity: string, unitId?: string) => ({
  id: eid(),
  kind: 'count',
  barcode,
  quantity,
  ...(unitId ? { unitId } : {}),
  scannedAt: '2026-12-01T10:00:00+03:00',
});

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Pack A', 'pack-a');
  coB = await seedCompany(t.db, 'Pack B', 'pack-b');
  coC = await seedCompany(t.db, 'Pack C', 'pack-c');
  adminA = await makeUser(coA, 'pack-a', 'admin', null);
  adminB = await makeUser(coB, 'pack-b', 'admin', null);
  adminC = await makeUser(coC, 'pack-c', 'admin', null);
  empA = await makeUser(coA, 'pack-a', 'emp', ['inventory.task.read', 'inventory.task.scan']);
  const wh = (await as(adminA.token).post('/warehouses', { code: 'MAIN', name: 'Main' })).body.data
    .id as string;
  const res = await as(adminA.token).post('/items', {
    barcode: '6290001',
    name: 'عصير',
    baseUnit: 'قطعة',
    units: [
      { name: 'صندوق', factor: '24', barcode: '6290001-BOX' },
      { name: 'علبة', factor: '6', barcode: '6290001-PACK6' },
    ],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  itemA = res.body.data as Item;
  boxUnit = itemA.units.find((u) => u.name === 'صندوق')!;
  await as(adminA.token).post(`/items/${itemA.id}/barcodes`, { barcode: '6290001-ALIAS' });
  const tk = (
    await as(adminA.token).post('/tasks', {
      title: 'جرد التعبئة',
      warehouseId: wh,
      assigneeIds: [empA.id],
    })
  ).body.data as { id: string; version: number };
  taskId = tk.id;
  expect(
    (await as(adminA.token).post(`/tasks/${taskId}/start`, { version: tk.version })).status,
  ).toBe(200);
});
afterAll(async () => {
  await t.cleanup();
});

describe('pack barcode resolution', () => {
  it('creates units with ids and barcodes; by-barcode resolves the pack unit', async () => {
    expect(boxUnit.barcode).toBe('6290001-BOX');
    const res = await as(adminA.token).get('/items/by-barcode/6290001-BOX');
    expect(res.status).toBe(200);
    const data = res.body.data as Item;
    expect(data.id).toBe(itemA.id);
    expect(data.matchedUnit).toMatchObject({ id: boxUnit.id, name: 'صندوق', factor: '24' });
    const primary = await as(adminA.token).get('/items/by-barcode/6290001');
    expect((primary.body.data as Item).matchedUnit).toBeNull();
  });

  it('list search and count search find the item by its pack barcode', async () => {
    const list = await as(adminA.token).get('/items?q=6290001-BOX');
    expect(list.body.data.map((i: Item) => i.id)).toContain(itemA.id);
    const search = await as(empA.token).get(`/tasks/${taskId}/item-search?q=6290001-BOX`);
    expect(search.body.data.map((i: { id: string }) => i.id)).toContain(itemA.id);
  });

  it('lookup preselects the matched pack unit', async () => {
    const res = await as(empA.token).get(`/tasks/${taskId}/lookup/6290001-BOX`);
    expect(res.status).toBe(200);
    expect(res.body.data.found).toBe(true);
    expect(res.body.data.matchedUnit).toMatchObject({
      id: boxUnit.id,
      name: 'صندوق',
      factor: '24',
    });
    expect(res.body.data.item.units).toContainEqual(
      expect.objectContaining({ id: boxUnit.id, barcode: '6290001-BOX' }),
    );
  });

  it('acceptance AC-04: two boxes and three pieces count 51', async () => {
    const scan = (events: object[]) => as(empA.token).post(`/tasks/${taskId}/scans`, { events });
    // بلا unitId: الخادم يختار وحدة التعبئة من الباركود. No unitId: the server picks the pack unit from the barcode.
    let res = await scan([ev('6290001-BOX', '2')]);
    expect(res.body.data[0].status).toBe('created');
    res = await scan([ev('6290001', '3')]);
    expect(res.body.data[0].status).toBe('created');
    const lookup = await as(empA.token).get(`/tasks/${taskId}/lookup/6290001`);
    expect(lookup.body.data.mine.entries).toBe(2);
    expect(Number(lookup.body.data.mine.baseQuantity)).toBe(51);
    const scans = await as(adminA.token).get(`/tasks/${taskId}/scans`);
    const box = scans.body.data.find((r: { barcode: string }) => r.barcode === '6290001-BOX');
    expect(box.unitName).toBe('صندوق');
    expect(Number(box.quantity)).toBe(2);
    expect(Number(box.baseQuantity)).toBe(48);
  });

  it('an explicit unitId overrides the scanned pack unit deliberately', async () => {
    const pack6 = itemA.units.find((u) => u.name === 'علبة')!;
    const res = await as(empA.token).post(`/tasks/${taskId}/scans`, {
      events: [ev('6290001-BOX', '1', pack6.id)],
    });
    expect(res.body.data[0].status).toBe('created');
    const scans = await as(adminA.token).get(`/tasks/${taskId}/scans`);
    const row = scans.body.data.find(
      (r: { unitName: string; quantity: string }) =>
        r.unitName === 'علبة' && Number(r.quantity) === 1,
    );
    expect(Number(row.baseQuantity)).toBe(6);
  });
});

describe('several pack units of one item', () => {
  it('2 cartons x24 + 3 packs x12 + 5 pieces = 89 in base units', async () => {
    const wh = (await as(adminA.token).post('/warehouses', { code: 'MULTI', name: 'Multi' })).body
      .data.id as string;
    const item = (
      await as(adminA.token).post('/items', {
        barcode: 'MULTI-1',
        name: 'مياه',
        baseUnit: 'حبة',
        units: [
          { name: 'علبة', factor: '12', barcode: 'MULTI-1-PACK12' },
          { name: 'كرتون', factor: '24', barcode: 'MULTI-1-BOX24' },
          { name: 'طبلية', factor: '480', barcode: 'MULTI-1-PALLET' },
        ],
      })
    ).body.data as Item;
    expect(item.units).toHaveLength(3);
    const tk = (
      await as(adminA.token).post('/tasks', {
        title: 'متعدد التعبئة',
        warehouseId: wh,
        assigneeIds: [empA.id],
      })
    ).body.data as { id: string; version: number };
    await as(adminA.token).post(`/tasks/${tk.id}/start`, { version: tk.version });
    const scan = (events: object[]) => as(empA.token).post(`/tasks/${tk.id}/scans`, { events });
    // بلا unitId في كل مسح: الباركود وحده يختار الوحدة والمعامل خادمياً.
    for (const [barcode, qty] of [
      ['MULTI-1-BOX24', '2'],
      ['MULTI-1-PACK12', '3'],
      ['MULTI-1', '5'],
    ] as const) {
      const res = await scan([ev(barcode, qty)]);
      expect(res.body.data[0].status).toBe('created');
    }
    const lookup = await as(empA.token).get(`/tasks/${tk.id}/lookup/MULTI-1`);
    expect(Number(lookup.body.data.mine.baseQuantity)).toBe(89);
    // التصدير يحمل الوحدات الثلاث والاستيراد لشركة جديدة يعيدها كلها.
    const exp = await as(adminA.token).get('/items/export');
    expect(exp.text).toContain('pack_unit3,pack_factor3,pack_barcode3');
    expect(exp.text).toContain('MULTI-1-PALLET');
    const applied = await csvPost(adminC.token, '/items/import?mode=apply', exp.text);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    const pallet = await as(adminC.token).get('/items/by-barcode/MULTI-1-PALLET');
    expect((pallet.body.data as Item).matchedUnit).toMatchObject({
      name: 'طبلية',
      factor: '480',
    });
  });
});

describe('one barcode namespace per company', () => {
  it('rejects collisions across item, alias and pack unit, naming the owner', async () => {
    const asPrimary = await as(adminA.token).post('/items', { barcode: '6290001-BOX', name: 'x' });
    expect(asPrimary.status).toBe(409);
    expect(asPrimary.body.error.message).toContain('صندوق');
    const asAlias = await as(adminA.token).post(`/items/${itemA.id}/barcodes`, {
      barcode: '6290001-BOX',
    });
    expect(asAlias.status).toBe(409);
    const unitVsPrimary = await as(adminA.token).post('/items', {
      barcode: 'OTHER-1',
      name: 'y',
      units: [{ name: 'كرتون', factor: '12', barcode: '6290001' }],
    });
    expect(unitVsPrimary.status).toBe(409);
    const unitVsAlias = await as(adminA.token).post('/items', {
      barcode: 'OTHER-2',
      name: 'y',
      units: [{ name: 'كرتون', factor: '12', barcode: '6290001-ALIAS' }],
    });
    expect(unitVsAlias.status).toBe(409);
    const unitVsUnit = await as(adminA.token).post('/items', {
      barcode: 'OTHER-3',
      name: 'y',
      units: [{ name: 'كرتون', factor: '12', barcode: '6290001-PACK6' }],
    });
    expect(unitVsUnit.status).toBe(409);
    expect(unitVsUnit.body.error.message).toContain('علبة');
  });

  it('allows the same pack barcode in another company and never leaks across RLS', async () => {
    const res = await as(adminB.token).post('/items', {
      barcode: 'B-1',
      name: 'صنف ب',
      units: [{ name: 'صندوق', factor: '24', barcode: '6290001-BOX' }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const bItem = res.body.data as Item;
    const resolved = await as(adminB.token).get('/items/by-barcode/6290001-BOX');
    expect((resolved.body.data as Item).id).toBe(bItem.id);
    // باركود لا يوجد إلا في ب لا يظهر في أ. A barcode existing only in B is invisible in A.
    await as(adminB.token).post('/items', {
      barcode: 'B-ONLY',
      name: 'خاص ب',
      units: [{ name: 'صندوق', factor: '10', barcode: 'B-ONLY-BOX' }],
    });
    expect((await as(adminA.token).get('/items/by-barcode/B-ONLY-BOX')).status).toBe(404);
    const lookup = await as(empA.token).get(`/tasks/${taskId}/lookup/B-ONLY-BOX`);
    expect(lookup.body.data.found).toBe(false);
  });
});

describe('stable unit identity', () => {
  it('editing an item counted by a unit keeps the unit id and barcode', async () => {
    const cur = (await as(adminA.token).get(`/items/${itemA.id}`)).body.data as Item;
    const res = await as(adminA.token).patch(`/items/${itemA.id}`, {
      version: cur.version,
      name: 'عصير محدّث',
      units: cur.units.map((u) => ({ name: u.name, factor: u.factor, barcode: u.barcode })),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = res.body.data as Item;
    expect(after.units.find((u) => u.name === 'صندوق')).toMatchObject({
      id: boxUnit.id,
      barcode: '6290001-BOX',
    });
  });

  it('refuses removing a unit that has count records', async () => {
    const cur = (await as(adminA.token).get(`/items/${itemA.id}`)).body.data as Item;
    const res = await as(adminA.token).patch(`/items/${itemA.id}`, {
      version: cur.version,
      units: cur.units
        .filter((u) => u.name !== 'صندوق')
        .map((u) => ({ id: u.id, name: u.name, factor: u.factor, barcode: u.barcode })),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('UNIT_IN_USE');
  });

  it('factor change is allowed, audit-logged, and old records keep their base quantity', async () => {
    const cur = (await as(adminA.token).get(`/items/${itemA.id}`)).body.data as Item;
    const res = await as(adminA.token).patch(`/items/${itemA.id}`, {
      version: cur.version,
      units: cur.units.map((u) => ({
        id: u.id,
        name: u.name,
        factor: u.name === 'صندوق' ? '25' : u.factor,
        barcode: u.barcode,
      })),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const scans = await as(adminA.token).get(`/tasks/${taskId}/scans`);
    const box = scans.body.data.find(
      (r: { barcode: string; quantity: string }) =>
        r.barcode === '6290001-BOX' && Number(r.quantity) === 2,
    );
    expect(Number(box.baseQuantity)).toBe(48);
    const logged = await withTenant(t.db, { companyId: coA }, async ({ trx }) =>
      trx
        .selectFrom('audit_log')
        .select('action')
        .where('action', '=', 'item.unit_factor_change')
        .execute(),
    );
    expect(logged.length).toBeGreaterThan(0);
    // إعادة المعامل كما كان لبقية الاختبارات. Restore the factor for the remaining tests.
    const back = (await as(adminA.token).get(`/items/${itemA.id}`)).body.data as Item;
    await as(adminA.token).patch(`/items/${itemA.id}`, {
      version: back.version,
      units: back.units.map((u) => ({
        id: u.id,
        name: u.name,
        factor: u.name === 'صندوق' ? '24' : u.factor,
        barcode: u.barcode,
      })),
    });
  });
});

describe('import and export round trip', () => {
  it('exports pack columns and imports them into a fresh company', async () => {
    const exp = await as(adminA.token).get('/items/export');
    expect(exp.status).toBe(200);
    expect(exp.text).toContain('pack_unit,pack_factor,pack_barcode');
    expect(exp.text).toContain('6290001-BOX');
    const applied = await csvPost(adminC.token, '/items/import?mode=apply', exp.text);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    const resolved = await as(adminC.token).get('/items/by-barcode/6290001-BOX');
    expect(resolved.status).toBe(200);
    expect((resolved.body.data as Item).matchedUnit).toMatchObject({ name: 'صندوق', factor: '24' });
    // إعادة الاستيراد نفسه لا تضاعف شيئاً. Re-importing the same file doubles nothing.
    const again = await csvPost(adminC.token, '/items/import?mode=apply', exp.text);
    expect(again.status).toBe(200);
    expect(again.body.data.created).toBe(0);
  });

  it('import creates pack units and rejects a primary barcode that is a pack barcode', async () => {
    const csv =
      'barcode,name,pack_unit,pack_factor,pack_barcode\r\n' +
      'IMP-1,مستورد,صندوق,24,IMP-1-BOX\r\n' +
      '6290001-BOX,مصادم,,,\r\n';
    const preview = await csvPost(adminA.token, '/items/import?mode=preview&skipInvalid=true', csv);
    expect(preview.status).toBe(200);
    expect(preview.body.data.errorsTotal).toBe(1);
    expect(preview.body.data.errors[0].code).toBe('BARCODE_TAKEN');
    const applied = await csvPost(adminA.token, '/items/import?mode=apply&skipInvalid=true', csv);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    const resolved = await as(adminA.token).get('/items/by-barcode/IMP-1-BOX');
    expect((resolved.body.data as Item).matchedUnit).toMatchObject({ name: 'صندوق', factor: '24' });
  });

  it('balances import resolves a pack barcode to its item in base units', async () => {
    const wh = (await as(adminA.token).post('/warehouses', { code: 'BAL', name: 'Bal' })).body.data
      .id as string;
    const tk = (
      await as(adminA.token).post('/tasks', { title: 'أرصدة', warehouseId: wh, assigneeIds: [] })
    ).body.data as { id: string };
    const res = await csvPost(
      adminA.token,
      `/tasks/${tk.id}/balances?mode=apply`,
      'barcode,quantity\r\n6290001-BOX,100\r\n',
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = await as(adminA.token).get(`/tasks/${tk.id}/balances`);
    expect(list.body.data[0].barcode).toBe('6290001');
    expect(Number(list.body.data[0].quantity)).toBe(100);
  });
});
