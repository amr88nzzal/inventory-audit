import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Permission } from '@inventory/shared';
import { createApp } from '../../app';
import { withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

// قوالب الوحدات على مستوى الشركة (شاشة الوحدات): إنشاء وتطبيق على صنف وعدّ استعمال
// وعزل بين الشركات، ومسح باركود الوحدة المطبقة يختار وحدته ومعامله خادمياً (89).
// Company unit templates (the Units screen): CRUD, applying to an item, usage counts and
// company isolation; scanning an applied unit's barcode picks its unit and factor server-side (89).

const PASSWORD = 'correct-horse-battery-9';
let t: TestDb;
let app: ReturnType<typeof createApp>;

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

interface Template {
  id: string;
  name: string;
  defaultFactor: string;
  description: string | null;
  itemCount: number;
  version: number;
}
interface ItemUnit {
  id: string;
  name: string;
  factor: string;
  barcode: string | null;
  templateId: string | null;
}
interface Item {
  id: string;
  version: number;
  barcode: string;
  units: ItemUnit[];
  barcodes: { id: string; barcode: string }[];
}

let adminA: { token: string; id: string };
let adminB: { token: string; id: string };
let readerA: { token: string; id: string };
let empA: { token: string; id: string };
let itemA: Item;
let taskId: string;
let seq = 90000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  const coA = await seedCompany(t.db, 'Units A', 'units-a');
  const coB = await seedCompany(t.db, 'Units B', 'units-b');
  adminA = await makeUser(coA, 'units-a', 'admin', null);
  adminB = await makeUser(coB, 'units-b', 'admin', null);
  readerA = await makeUser(coA, 'units-a', 'reader', ['inventory.item.read']);
  empA = await makeUser(coA, 'units-a', 'emp', ['inventory.task.read', 'inventory.task.scan']);
  const wh = (await as(adminA.token).post('/warehouses', { code: 'MAIN', name: 'Main' })).body.data
    .id as string;
  const res = await as(adminA.token).post('/items', {
    barcode: '6291001',
    name: 'مياه',
    baseUnit: 'قطعة',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  itemA = res.body.data as Item;
  const tk = (
    await as(adminA.token).post('/tasks', {
      title: 'جرد الوحدات',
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

describe('unit templates', () => {
  let box: Template;
  let carton: Template;

  it('creates templates and lists them with zero usage; duplicate names are refused', async () => {
    const res = await as(adminA.token).post('/unit-templates', {
      name: 'صندوق',
      defaultFactor: '24',
      description: 'صندوق مياه',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    box = res.body.data as Template;
    expect(box).toMatchObject({ name: 'صندوق', defaultFactor: '24', itemCount: 0, version: 1 });
    carton = (
      await as(adminA.token).post('/unit-templates', { name: 'كرتونة', defaultFactor: '12' })
    ).body.data as Template;
    const dup = await as(adminA.token).post('/unit-templates', {
      name: 'صندوق',
      defaultFactor: '20',
    });
    expect(dup.status).toBe(400);
    const list = await as(adminA.token).get('/unit-templates');
    expect(list.body.data.map((x: Template) => x.name)).toEqual(['كرتونة', 'صندوق']);
  });

  it('a reader can list but cannot create; another company sees none of them', async () => {
    expect((await as(readerA.token).get('/unit-templates')).status).toBe(200);
    expect(
      (await as(readerA.token).post('/unit-templates', { name: 'طبلية', defaultFactor: '960' }))
        .status,
    ).toBe(403);
    const listB = await as(adminB.token).get('/unit-templates');
    expect(listB.body.data).toEqual([]);
    // نفس الاسم في شركة أخرى مسموح، ولا يتسرب قالب الشركة الأولى.
    // The same name in another company is allowed; the first company's template never leaks.
    const own = await as(adminB.token).post('/unit-templates', {
      name: 'صندوق',
      defaultFactor: '24',
    });
    expect(own.status).toBe(201);
    expect(
      (await as(adminB.token).patch(`/unit-templates/${box.id}`, { version: 1, name: 'x' })).status,
    ).toBe(404);
  });

  it('applying templates creates pack units with barcodes; scanning them counts 89', async () => {
    let res = await as(adminA.token).post(`/unit-templates/${box.id}/apply`, {
      itemId: itemA.id,
      barcode: '6291001-BOX',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    res = await as(adminA.token).post(`/unit-templates/${carton.id}/apply`, {
      itemId: itemA.id,
      barcode: '6291001-CTN',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const item = res.body.data as Item;
    expect(item.units).toContainEqual(
      expect.objectContaining({
        name: 'صندوق',
        factor: '24',
        barcode: '6291001-BOX',
        templateId: box.id,
      }),
    );
    expect(item.units).toContainEqual(
      expect.objectContaining({
        name: 'كرتونة',
        factor: '12',
        barcode: '6291001-CTN',
        templateId: carton.id,
      }),
    );
    const list = await as(adminA.token).get('/unit-templates');
    expect(list.body.data.find((x: Template) => x.id === box.id).itemCount).toBe(1);

    // بلا unitId: الخادم يختار الوحدة من الباركود. 2×24 + 3×12 + 5 = 89.
    // No unitId: the server picks the unit from the barcode. 2×24 + 3×12 + 5 = 89.
    const scan = (barcode: string, quantity: string) =>
      as(empA.token).post(`/tasks/${taskId}/scans`, {
        events: [
          {
            id: eid(),
            kind: 'count',
            barcode,
            quantity,
            scannedAt: '2026-12-01T10:00:00+03:00',
          },
        ],
      });
    expect((await scan('6291001-BOX', '2')).body.data[0].status).toBe('created');
    expect((await scan('6291001-CTN', '3')).body.data[0].status).toBe('created');
    expect((await scan('6291001', '5')).body.data[0].status).toBe('created');
    const lookup = await as(empA.token).get(`/tasks/${taskId}/lookup/6291001`);
    expect(Number(lookup.body.data.mine.baseQuantity)).toBe(89);
  });

  it('re-applying updates the same-named unit factor per item, template default untouched', async () => {
    const res = await as(adminA.token).post(`/unit-templates/${carton.id}/apply`, {
      itemId: itemA.id,
      factor: '10',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const unit = (res.body.data as Item).units.find((u) => u.name === 'كرتونة')!;
    expect(unit.factor).toBe('10');
    expect(unit.barcode).toBe('6291001-CTN');
    const list = await as(adminA.token).get('/unit-templates');
    expect(list.body.data.find((x: Template) => x.id === carton.id).defaultFactor).toBe('12');
    // إعادة المعامل كما كان حتى لا تتحرك قراءات سابقة المعنى في بقية الاختبارات.
    // Restore the factor so later tests keep their meaning.
    await as(adminA.token).post(`/unit-templates/${carton.id}/apply`, {
      itemId: itemA.id,
      factor: '12',
    });
  });

  it('a colliding barcode on apply is refused naming the namespace', async () => {
    const pallet = (
      await as(adminA.token).post('/unit-templates', { name: 'طبلية', defaultFactor: '960' })
    ).body.data as Template;
    const res = await as(adminA.token).post(`/unit-templates/${pallet.id}/apply`, {
      itemId: itemA.id,
      barcode: '6291001-BOX',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('BARCODE_TAKEN');
    const primary = await as(adminA.token).post(`/unit-templates/${pallet.id}/apply`, {
      itemId: itemA.id,
      barcode: '6291001',
    });
    expect(primary.status).toBe(409);
  });

  it('editing a template needs its version; deleting it keeps item units intact', async () => {
    const stale = await as(adminA.token).patch(`/unit-templates/${box.id}`, {
      version: 99,
      description: 'جديد',
    });
    expect(stale.status).toBe(409);
    const edited = await as(adminA.token).patch(`/unit-templates/${box.id}`, {
      version: box.version,
      description: 'صندوق 24 قطعة',
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect((edited.body.data as Template).version).toBe(box.version + 1);

    expect((await as(adminA.token).del(`/unit-templates/${carton.id}`)).status).toBe(200);
    const list = await as(adminA.token).get('/unit-templates');
    expect(list.body.data.map((x: Template) => x.name)).not.toContain('كرتونة');
    const item = (await as(adminA.token).get(`/items/${itemA.id}`)).body.data as Item;
    expect(item.units).toContainEqual(
      expect.objectContaining({ name: 'كرتونة', factor: '12', barcode: '6291001-CTN' }),
    );
    const byBarcode = await as(adminA.token).get('/items/by-barcode/6291001-CTN');
    expect(byBarcode.status).toBe(200);
  });

  it('saving an item unit chosen from the dropdown links its template; unknown templates are refused', async () => {
    const created = (
      await as(adminA.token).post('/items', { barcode: '6291002', name: 'عصير', baseUnit: 'قطعة' })
    ).body.data as Item;
    // اختيار «صندوق ×24» من القائمة ثم تعديل معامله لهذا الصنف إلى 20: الربط يبقى.
    // Choosing "box ×24" from the dropdown then editing its factor for this item to 20: the link stays.
    const linked = await as(adminA.token).patch(`/items/${created.id}`, {
      version: created.version,
      units: [{ name: 'صندوق', factor: '20', barcode: '6291002-BOX', templateId: box.id }],
    });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect((linked.body.data as Item).units).toContainEqual(
      expect.objectContaining({ name: 'صندوق', factor: '20', templateId: box.id }),
    );
    const list = await as(adminA.token).get('/unit-templates');
    expect(list.body.data.find((x: Template) => x.id === box.id)?.itemCount).toBeGreaterThan(0);

    const v = (linked.body.data as Item).version;
    const unknown = await as(adminA.token).patch(`/items/${created.id}`, {
      version: v,
      units: [
        {
          name: 'صندوق',
          factor: '20',
          barcode: '6291002-BOX',
          templateId: '99999999-9999-4999-8999-999999999999',
        },
      ],
    });
    expect(unknown.status).toBe(400);

    // وحدة حالية بلا قالب (templateId: null) تبقى قابلة للحفظ دون كسر.
    // A current unit with no template (templateId: null) stays savable without breaking.
    const legacy = await as(adminA.token).patch(`/items/${created.id}`, {
      version: v,
      units: [{ name: 'صندوق', factor: '20', barcode: '6291002-BOX', templateId: null }],
    });
    expect(legacy.status, JSON.stringify(legacy.body)).toBe(200);
    expect((legacy.body.data as Item).units[0]?.templateId).toBeNull();
    // فكّ الربط لا يمسّ الوحدة نفسها: الاسم والمعامل والباركود تبقى كما هي.
    // Unlinking does not touch the unit itself: name, factor and barcode stay.
    expect((legacy.body.data as Item).units).toContainEqual(
      expect.objectContaining({ name: 'صندوق', factor: '20', barcode: '6291002-BOX' }),
    );
    const byBarcode = await as(adminA.token).get('/items/by-barcode/6291002-BOX');
    expect(byBarcode.status).toBe(200);
  });
});
