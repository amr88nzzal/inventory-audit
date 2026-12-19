import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Permission } from '@inventory/shared';
import { createApp } from '../../app';
import { withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

// دفعات سهلي سوفت: شارة التصدير، إخفاء الغائبة عن الاستيراد، تقرير PDF.
// Sahlisoft batches: export badge, hide-absent import, PDF report.

const PASSWORD = 'correct-horse-battery-9';
let t: TestDb;
let app: ReturnType<typeof createApp>;
let co: string;
let admin: { token: string; id: string };
let counter: { token: string; id: string };
let wh: string;

const login = async (username: string): Promise<string> => {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ companyCode: 'sahli', username, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.accessToken as string;
};
const makeUser = async (
  username: string,
  perms: Permission[] | null,
): Promise<{ token: string; id: string }> => {
  const id = await seedLoginUser(t.db, co, username, PASSWORD);
  await withTenant(t.db, { companyId: co }, async ({ trx }) => {
    if (perms === null) {
      await ensureUserRole(trx, co, id, await ensureAdminRole(trx, co, null), null);
    } else {
      const role = await ensureRole(
        trx,
        co,
        { name: `r-${username}`, description: '', permissions: perms },
        null,
      );
      await ensureUserRole(trx, co, id, role, null);
    }
  });
  return { token: await login(username), id };
};
const as = (token: string) => ({
  get: (url: string) => request(app).get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  post: (url: string, body: object = {}) =>
    request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (url: string, body: object = {}) =>
    request(app).patch(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
});
const csvPost = (url: string, csv: string) =>
  request(app)
    .post(`/api/v1${url}`)
    .set('Authorization', `Bearer ${admin.token}`)
    .set('Content-Type', 'text/csv')
    .send(csv);

let seq = 9000;
const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const scan = (taskId: string, barcode: string, quantity: string) =>
  as(counter.token).post(`/tasks/${taskId}/scans`, {
    events: [
      {
        id: eid(),
        kind: 'count',
        barcode,
        quantity,
        scannedAt: '2026-12-19T10:00:00+03:00',
      },
    ],
  });

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  co = await seedCompany(t.db, 'Sahli', 'sahli');
  admin = await makeUser('admin', null);
  counter = await makeUser('counter', ['inventory.task.read', 'inventory.task.scan']);
  const w = await as(admin.token).post('/warehouses', { code: 'MAIN', name: 'الرئيسي' });
  expect(w.status, JSON.stringify(w.body)).toBe(201);
  wh = w.body.data.id as string;
});
afterAll(async () => {
  await t.cleanup();
});

describe('export badge', () => {
  it('never -> exported after CSV -> changed after a new scan; blind counter sees null', async () => {
    const item = await as(admin.token).post('/items', { barcode: 'EB-1', name: 'حليب' });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    const tk = await as(admin.token).post('/tasks', {
      title: 'جرد الشارة',
      warehouseId: wh,
      assigneeIds: [counter.id],
    });
    expect(tk.status, JSON.stringify(tk.body)).toBe(201);
    const id = tk.body.data.id as string;
    expect(
      (await csvPost(`/tasks/${id}/balances?mode=apply`, 'barcode,quantity\nEB-1,10\n')).status,
    ).toBe(200);
    const fresh = (await as(admin.token).get(`/tasks/${id}`)).body.data;
    expect(fresh.exportState).toMatchObject({ status: 'never', lastExportedAt: null });
    const started = await as(admin.token).post(`/tasks/${id}/start`, { version: fresh.version });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect((await scan(id, 'EB-1', '7')).status).toBe(200);

    const csv = await as(admin.token).get(`/tasks/${id}/results/export`);
    expect(csv.status).toBe(200);
    const after = (await as(admin.token).get(`/tasks/${id}`)).body.data;
    expect(after.exportState.status).toBe('exported');
    expect(after.exportState.lastExportKind).toBe('csv');
    expect(after.exportState.lastExportedAt).toBeTruthy();

    // العدّاد الأعمى لا يرى الشارة أصلًا. The blind counter never sees the badge.
    const blind = (await as(counter.token).get(`/tasks/${id}`)).body.data;
    expect(blind.exportState).toBeNull();

    expect((await scan(id, 'EB-1', '1')).status).toBe(200);
    const changed = (await as(admin.token).get(`/tasks/${id}`)).body.data;
    expect(changed.exportState.status).toBe('changed');
    expect(changed.exportState.lastExportedAt).toBe(after.exportState.lastExportedAt);
  });
});

describe('hide absent from import', () => {
  it('preview counts hidden/restored; manual never hides; restore and reimport work', async () => {
    const manual = await as(admin.token).post('/items', { barcode: 'HD-M', name: 'يدوي' });
    expect(manual.status).toBe(201);
    const first = await csvPost('/items/import?mode=apply', 'barcode,name\nHD-1,أول\nHD-2,ثانٍ\n');
    expect(first.body.data).toMatchObject({ created: 2, hidden: 0, restored: 0 });

    const preview = await csvPost(
      '/items/import?mode=preview&hideAbsent=true',
      'barcode,name\nHD-1,أول\nHD-3,ثالث\n',
    );
    expect(preview.body.data).toMatchObject({
      created: 1,
      unchanged: 1,
      hidden: 1,
      restored: 0,
    });
    // المعاينة لا تخفي شيئًا. Preview hides nothing.
    let list = (await as(admin.token).get('/items?q=HD-&pageSize=50')).body.data as {
      barcode: string;
    }[];
    expect(list.map((i) => i.barcode)).toEqual(expect.arrayContaining(['HD-M', 'HD-1', 'HD-2']));

    const applied = await csvPost(
      '/items/import?mode=apply&hideAbsent=true',
      'barcode,name\nHD-1,أول\nHD-3,ثالث\n',
    );
    expect(applied.body.data).toMatchObject({ created: 1, hidden: 1 });
    list = (await as(admin.token).get('/items?q=HD-&pageSize=50')).body.data;
    const visible = list.map((i) => i.barcode);
    expect(visible).toContain('HD-M'); // اليدوي لا يُخفى أبدًا. Manual never hides.
    expect(visible).toContain('HD-1');
    expect(visible).toContain('HD-3');
    expect(visible).not.toContain('HD-2');

    const withHidden = (await as(admin.token).get('/items?q=HD-&pageSize=50&includeHidden=true'))
      .body.data as { id: string; barcode: string; version: number; importHidden: boolean }[];
    const hd2 = withHidden.find((i) => i.barcode === 'HD-2');
    expect(hd2?.importHidden).toBe(true);

    // الاسترجاع اليدوي. Manual restore.
    const restored = await as(admin.token).patch(`/items/${hd2!.id}`, {
      version: hd2!.version,
      importHidden: false,
    });
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.data.importHidden).toBe(false);

    // إخفاء مجددًا ثم عودة بالملف تُحسب restored. Hide again, then the file restores it.
    await csvPost('/items/import?mode=apply&hideAbsent=true', 'barcode,name\nHD-1,أول\n');
    const back = await csvPost(
      '/items/import?mode=apply&hideAbsent=true',
      'barcode,name\nHD-1,أول\nHD-2,ثانٍ\n',
    );
    expect(back.body.data).toMatchObject({ restored: 1 });
    list = (await as(admin.token).get('/items?q=HD-2')).body.data;
    expect(list.map((i) => i.barcode)).toContain('HD-2');
  });
});

describe('official PDF report', () => {
  it('serves a PDF with the export badge stamped; counter gets 403', async () => {
    await as(admin.token).post('/items', { barcode: 'PDF-1', name: 'سكر' });
    const tk = await as(admin.token).post('/tasks', {
      title: 'محضر',
      warehouseId: wh,
      assigneeIds: [counter.id],
    });
    const id = tk.body.data.id as string;
    await csvPost(`/tasks/${id}/balances?mode=apply`, 'barcode,quantity\nPDF-1,10\n');
    const fresh = (await as(admin.token).get(`/tasks/${id}`)).body.data;
    await as(admin.token).post(`/tasks/${id}/start`, { version: fresh.version });
    await scan(id, 'PDF-1', '8');

    expect((await as(counter.token).get(`/tasks/${id}/reports/pdf`)).status).toBe(403);
    const res = await request(app)
      .get(`/api/v1/tasks/${id}/reports/pdf`)
      .set('Authorization', `Bearer ${admin.token}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('-report.pdf');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const after = (await as(admin.token).get(`/tasks/${id}`)).body.data;
    expect(after.exportState).toMatchObject({ status: 'exported', lastExportKind: 'pdf' });
  });
});
