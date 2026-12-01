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
let outsider: { token: string; id: string };
let taskId: string;
let blindId: string;
let unitCarton: string;
let seq = 70000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const ev = (barcode: string, quantity: string, unitId?: string) => ({
  id: eid(),
  kind: 'count',
  barcode,
  quantity,
  ...(unitId ? { unitId } : {}),
  scannedAt: '2026-12-01T10:00:00+03:00',
});
type Lookup = {
  found: boolean;
  item: {
    id: string;
    name: string;
    sku: string | null;
    baseUnit: string;
    units: { id: string; name: string; factor: string }[];
  } | null;
  mine: { entries: number; baseQuantity: string };
  restricted: boolean;
};
const lookup = async (token: string, tid: string, barcode: string) =>
  as(token).get(`/tasks/${tid}/lookup/${encodeURIComponent(barcode)}`);

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Look A', 'look-a');
  coB = await seedCompany(t.db, 'Look B', 'look-b');
  adminA = await makeUser(coA, 'look-a', 'admin', null);
  adminB = await makeUser(coB, 'look-b', 'admin', null);
  const scan: Permission[] = ['inventory.task.read', 'inventory.task.scan'];
  emp1 = await makeUser(coA, 'look-a', 'emp1', scan);
  emp2 = await makeUser(coA, 'look-a', 'emp2', scan);
  outsider = await makeUser(coA, 'look-a', 'outsider', scan);
  const wh = (await as(adminA.token).post('/warehouses', { code: 'MAIN', name: 'Main' })).body.data
    .id as string;
  const it = await as(adminA.token).post('/items', {
    barcode: 'L-100',
    sku: 'SKU-1',
    name: 'حليب',
    baseUnit: 'حبة',
    units: [
      { name: 'كرتون', factor: '12' },
      { name: 'علبة', factor: '6' },
    ],
  });
  expect(it.status, JSON.stringify(it.body)).toBe(201);
  await as(adminA.token).post('/items', { barcode: 'L-200', name: 'سكر' });
  const off = await as(adminA.token).post('/items', { barcode: 'L-OFF', name: 'متوقف' });
  expect(
    (
      await as(adminA.token).patch(`/items/${off.body.data.id}`, {
        version: off.body.data.version,
        active: false,
      })
    ).status,
  ).toBe(200);
  await as(adminA.token).post(`/items/${it.body.data.id}/barcodes`, { barcode: 'L-ALIAS' });
  const mkTask = async (title: string, blindCount: boolean) => {
    const tk = (
      await as(adminA.token).post('/tasks', {
        title,
        warehouseId: wh,
        blindCount,
        assigneeIds: [emp1.id, emp2.id],
      })
    ).body.data as { id: string; version: number };
    expect(
      (await as(adminA.token).post(`/tasks/${tk.id}/start`, { version: tk.version })).status,
    ).toBe(200);
    return tk.id;
  };
  taskId = await mkTask('عادية', false);
  blindId = await mkTask('عمياء', true);
  const full = await as(emp1.token).get(`/tasks/${taskId}/lookup/L-100`);
  unitCarton = (full.body.data as Lookup).item!.units.find((u) => u.name === 'كرتون')!.id;
});
afterAll(async () => {
  await t.cleanup();
});

describe('barcode lookup for the count screen', () => {
  it('returns the item card with units, resolves an alias, and starts with nothing counted', async () => {
    const r = await lookup(emp1.token, taskId, 'L-100');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body.data as Lookup;
    expect(d).toMatchObject({
      found: true,
      restricted: false,
      mine: { entries: 0, baseQuantity: '0' },
      item: { name: 'حليب', sku: 'SKU-1', baseUnit: 'حبة' },
    });
    expect(d.item!.units.map((u) => [u.name, u.factor])).toEqual([
      ['علبة', '6.000000'],
      ['كرتون', '12.000000'],
    ]);
    const alias = (await lookup(emp1.token, taskId, 'L-ALIAS')).body.data as Lookup;
    expect(alias.item!.name).toBe('حليب');
  });

  it('an inactive item is not found (it cannot be counted either)', async () => {
    expect((await lookup(emp1.token, taskId, 'L-OFF')).body.data).toMatchObject({ found: false });
  });

  it('an unknown barcode is found:false (not an error)', async () => {
    const r = await lookup(emp1.token, taskId, 'NOPE-1');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ found: false, item: null, restricted: false });
  });

  it('sums only my own active counts in base units; voided counts and other users are excluded', async () => {
    const a = ev('L-100', '2');
    const b = ev('L-100', '1', unitCarton); // 12 حبة
    const gone = ev('L-100', '50');
    expect(
      (await as(emp1.token).post(`/tasks/${taskId}/scans`, { events: [a, b, gone] })).status,
    ).toBe(200);
    expect(
      (
        await as(emp1.token).post(`/tasks/${taskId}/scans`, {
          events: [
            { id: eid(), kind: 'void', voidsId: gone.id, scannedAt: '2026-12-01T10:01:00+03:00' },
          ],
        })
      ).status,
    ).toBe(200);
    expect(
      (await as(emp2.token).post(`/tasks/${taskId}/scans`, { events: [ev('L-100', '7')] })).status,
    ).toBe(200);
    const mine = ((await lookup(emp1.token, taskId, 'L-100')).body.data as Lookup).mine;
    expect(mine.entries).toBe(2);
    expect(Number(mine.baseQuantity)).toBe(14);
    const theirs = ((await lookup(emp2.token, taskId, 'L-100')).body.data as Lookup).mine;
    expect(theirs.entries).toBe(1);
    expect(Number(theirs.baseQuantity)).toBe(7);
    // صنف آخر لم يُعدّ. Another item, not counted.
    expect(((await lookup(emp1.token, taskId, 'L-200')).body.data as Lookup).mine.entries).toBe(0);
  });

  it('works on a blind task and never exposes other people’s totals', async () => {
    await as(emp2.token).post(`/tasks/${blindId}/scans`, { events: [ev('L-200', '987')] });
    const d = (await lookup(emp1.token, blindId, 'L-200')).body.data as Lookup;
    expect(d.found).toBe(true);
    expect(d.mine).toEqual({ entries: 0, baseQuantity: '0' });
    expect(JSON.stringify(d)).not.toMatch(/987/);
  });

  it('marks an item under recount by another reviewer as restricted', async () => {
    const rc = await as(adminA.token).post(`/tasks/${blindId}/recounts`, {
      itemIds: [((await lookup(emp1.token, blindId, 'L-200')).body.data as Lookup).item!.id],
      assigneeId: emp1.id,
    });
    expect(rc.status, JSON.stringify(rc.body)).toBe(200);
    expect(((await lookup(emp1.token, blindId, 'L-200')).body.data as Lookup).restricted).toBe(
      false,
    );
    expect(((await lookup(emp2.token, blindId, 'L-200')).body.data as Lookup).restricted).toBe(
      true,
    );
  });

  it('is 404 for a non-assignee and for another company, 403 without scan permission, 401 without a token', async () => {
    expect((await lookup(outsider.token, taskId, 'L-100')).status).toBe(404);
    expect((await lookup(adminB.token, taskId, 'L-100')).status).toBe(404);
    const reader = await makeUser(coA, 'look-a', 'reader', ['inventory.task.read']);
    expect((await lookup(reader.token, taskId, 'L-100')).status).toBe(403);
    expect((await request(app).get(`/api/v1/tasks/${taskId}/lookup/L-100`)).status).toBe(401);
  });

  it('rejects a malformed barcode with 404 instead of searching', async () => {
    expect((await lookup(emp1.token, taskId, 'bad code')).status).toBe(404);
  });
});

type Hit = { id: string; barcode: string; sku: string | null; name: string; baseUnit: string };
const search = async (token: string, tid: string, q: string) =>
  as(token).get(`/tasks/${tid}/item-search?q=${encodeURIComponent(q)}`);
const names = async (q: string, token = emp1.token, tid = taskId): Promise<string[]> => {
  const r = await search(token, tid, q);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.data as Hit[]).map((h) => h.name);
};

describe('manual item search for a damaged barcode', () => {
  beforeAll(async () => {
    for (const [barcode, name, sku] of [
      ['629100234', 'عصير برتقال', 'JUI-1'],
      ['629100235', 'عصير تفاح', 'JUI-2'],
      ['700000001', 'أرز بسمتي', null],
      ['629100236', 'عصير أناناس', null],
    ] as const)
      await as(adminA.token).post('/items', { barcode, name, ...(sku ? { sku } : {}) });
    for (let i = 10; i < 28; i++)
      await as(adminA.token).post('/items', { barcode: `BULK-${i}`, name: `منتج كثير ${i}` });
  });

  it('finds by name, SKU, or any part of a barcode, returning what the card needs', async () => {
    expect(await names('برتقال')).toEqual(['عصير برتقال']);
    expect(await names('أرز بسمتي')).toEqual(['أرز بسمتي']);
    expect(await names('jui-2')).toEqual(['عصير تفاح']);
    expect(await names('10023')).toEqual(['عصير أناناس', 'عصير برتقال', 'عصير تفاح']);
    const r = (await search(emp1.token, taskId, 'برتقال')).body.data as Hit[];
    expect(r[0]).toMatchObject({
      barcode: '629100234',
      sku: 'JUI-1',
      baseUnit: expect.any(String),
    });
    expect(typeof r[0]!.id).toBe('string');
  });

  it('ignores Arabic letter variants, and every word must match', async () => {
    expect(await names('ارز بسمتي')).toEqual(['أرز بسمتي']);
    expect(await names('عصير')).toEqual(['عصير أناناس', 'عصير برتقال', 'عصير تفاح']);
    expect(await names('عصير تفاح')).toEqual(['عصير تفاح']);
    expect(await names('عصير موز')).toEqual([]);
  });

  it('returns at most 15 hits in name order, and nothing for a too-short or blank search', async () => {
    const many = await names('منتج كثير');
    expect(many).toHaveLength(15);
    expect(many).toEqual([...many].sort((a, b) => a.localeCompare(b)));
    expect(await names('م')).toEqual([]);
    expect(await names('')).toEqual([]);
    expect(await names('   ')).toEqual([]);
  });

  it('treats % and _ literally and skips inactive items', async () => {
    expect(await names('%%')).toEqual([]);
    expect(await names('__')).toEqual([]);
    expect(await names('متوقف')).toEqual([]);
  });

  it('is limited to assigned counters: 404 outsider and other company, 403 without scan, 401 anonymous', async () => {
    expect((await search(outsider.token, taskId, 'عصير')).status).toBe(404);
    expect((await search(adminB.token, taskId, 'عصير')).status).toBe(404);
    const reader = await makeUser(coA, 'look-a', 'reader2', ['inventory.task.read']);
    expect((await search(reader.token, taskId, 'عصير')).status).toBe(403);
    expect((await request(app).get(`/api/v1/tasks/${taskId}/item-search?q=عصير`)).status).toBe(401);
  });

  it('does not search another company’s items', async () => {
    await as(adminB.token).post('/items', { barcode: 'B-ONLY-1', name: 'عصير سري' });
    expect(await names('سري')).toEqual([]);
  });
});
