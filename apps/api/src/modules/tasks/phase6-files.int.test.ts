import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureUserRole } from '../rbac';
import { readXlsx, writeXlsx } from '../../xlsx';

// المرحلة 6: ملف الدورة CSV/Excel بالأعمدة الـ13، ربط اللقطة، والتقارير الثلاثة.
// Phase 6: the cycle file in CSV/Excel with the 13 columns, snapshot binding, and the three reports.
const PASSWORD = 'correct-horse-battery-9';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let t: TestDb;
let app: ReturnType<typeof createApp>;
let admin: string;
let emp: { token: string; id: string };
let wh: string;

const login = async (username: string): Promise<string> => {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ companyCode: 'phase6', username, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.accessToken as string;
};
const as = (token: string) => ({
  get: (url: string) => request(app).get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  post: (url: string, body: object = {}) =>
    request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
});
const upload = (token: string, url: string, body: Buffer | string, type: string) =>
  request(app)
    .post(`/api/v1${url}`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', type)
    .send(body);
const download = async (token: string, url: string) => {
  const res = await request(app)
    .get(`/api/v1${url}`)
    .set('Authorization', `Bearer ${token}`)
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  return res;
};

const HEADERS = [
  'الباركود',
  'الاسم',
  'المورد',
  'المجموعة/الفئة',
  'الرصيد النظري',
  'الوحدة الأساسية',
  'رمز المادة',
  'وحدة التعبئة',
  'معامل التعبئة',
  'باركود التعبئة',
  'وحدة التعبئة 2',
  'معامل التعبئة 2',
  'باركود التعبئة 2',
];
const ROWS: (string | number)[][] = [
  [
    '6281000000011',
    'مياه 330 مل',
    'مورد أ',
    'مشروبات',
    100,
    'عبوة',
    '2055',
    'صندوق',
    24,
    '6281000000028',
    '',
    '',
    '',
  ],
  ['6281000000035', 'بسكويت', 'مورد ب', 'حلويات', 0, 'قطعة', '1011', '', '', '', '', '', ''],
  [
    '6281000000042',
    'عصير 1 لتر',
    'مورد أ',
    'مشروبات',
    50,
    'علبة',
    '2056',
    'كرتونة',
    12,
    '6281000000059',
    '',
    '',
    '',
  ],
];
const cycleCsv = '﻿' + [HEADERS, ...ROWS].map((r) => r.join(';')).join('\n') + '\n';
const cycleXlsx = (): Buffer =>
  writeXlsx([{ name: 'الأصناف', rows: [HEADERS, ...ROWS], rtl: true }]);

const mkTask = async (): Promise<{ id: string; taskNo: number; version: number }> => {
  const res = await as(admin).post('/tasks', {
    title: 'جرد دورة',
    warehouseId: wh,
    assigneeIds: [emp.id],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  const co = await seedCompany(t.db, 'Phase6', 'phase6');
  const adminId = await seedLoginUser(t.db, co, 'admin', PASSWORD);
  const empId = await seedLoginUser(t.db, co, 'emp', PASSWORD);
  await withTenant(t.db, { companyId: co }, async ({ trx }) => {
    await ensureUserRole(trx, co, adminId, await ensureAdminRole(trx, co, null), null);
    await ensureUserRole(trx, co, empId, await ensureAdminRole(trx, co, null), null);
  });
  admin = await login('admin');
  emp = { token: await login('emp'), id: empId };
  const w = await as(admin).post('/warehouses', { code: 'MAIN', name: 'main' });
  expect(w.status, JSON.stringify(w.body)).toBe(201);
  wh = w.body.data.id;
});
afterAll(async () => {
  await t.cleanup();
});

describe('cycle import (CSV and Excel, same 13 columns)', () => {
  it('CSV preview/apply creates items and binds the snapshot, true zero included', async () => {
    const tk = await mkTask();
    const prev = await upload(
      admin,
      `/tasks/${tk.id}/cycle-import?mode=preview`,
      cycleCsv,
      'text/csv',
    );
    expect(prev.status, JSON.stringify(prev.body)).toBe(200);
    expect(prev.body.data).toMatchObject({ created: 3, balancesBound: 3, errorsTotal: 0 });
    // المعاينة لا تكتب: لا لقطة بعد. Preview writes nothing: no snapshot yet.
    const before = await as(admin).get(`/tasks/${tk.id}/balances`);
    expect(before.body.data).toHaveLength(0);

    const applied = await upload(
      admin,
      `/tasks/${tk.id}/cycle-import?mode=apply`,
      cycleCsv,
      'text/csv',
    );
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.data).toMatchObject({ created: 3, balancesBound: 3 });
    const balances = await as(admin).get(`/tasks/${tk.id}/balances?pageSize=50`);
    const byBarcode = new Map(
      (balances.body.data as { barcode: string; quantity: string }[]).map((b) => [
        b.barcode,
        b.quantity,
      ]),
    );
    expect(byBarcode.get('6281000000011')).toBe('100.000');
    // الصفر الحقيقي مربوط كصف لقطة، لا غائب. The true zero is bound as a snapshot row, not absent.
    expect(byBarcode.get('6281000000035')).toBe('0.000');
    const task = await as(admin).get(`/tasks/${tk.id}`);
    expect(task.body.data.balancesCount).toBe(3);
  });

  it('the same file as Excel gives the same result on a second task', async () => {
    const tk = await mkTask();
    const applied = await upload(
      admin,
      `/tasks/${tk.id}/cycle-import?mode=apply`,
      cycleXlsx(),
      XLSX_MIME,
    );
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    // الأصناف موجودة من الاختبار السابق مطابقة، واللقطة تُربط كاملة. Items already exist unchanged; the snapshot binds in full.
    expect(applied.body.data).toMatchObject({
      created: 0,
      unchanged: 3,
      balancesBound: 3,
      errorsTotal: 0,
    });
    const balances = await as(admin).get(`/tasks/${tk.id}/balances?pageSize=50`);
    expect(balances.body.data).toHaveLength(3);
  });

  it('blank theoretical is an error (unlinked is not zero) and a missing column is refused', async () => {
    const tk = await mkTask();
    const blank = cycleCsv.replace(';100;', ';;');
    const res = await upload(admin, `/tasks/${tk.id}/cycle-import?mode=apply`, blank, 'text/csv');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_INVALID');
    const noCol = 'الباركود;الاسم\n6281000000011;مياه\n';
    const res2 = await upload(admin, `/tasks/${tk.id}/cycle-import?mode=apply`, noCol, 'text/csv');
    expect(res2.status).toBe(422);
    expect(res2.body.error.code).toBe('IMPORT_MISSING_COLUMNS');
  });

  it('items import alone accepts Excel and reports balances it does not store', async () => {
    const res = await upload(admin, '/items/import?mode=preview', cycleXlsx(), XLSX_MIME);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.theoreticalBalances).toBe(3);
  });

  it('balances upload accepts the 13-column Excel file too', async () => {
    const tk = await mkTask();
    const res = await upload(admin, `/tasks/${tk.id}/balances?mode=apply`, cycleXlsx(), XLSX_MIME);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.validRows).toBe(3);
  });
});

describe('Excel reports (separate and combined)', () => {
  const NOW = '2026-12-19T10:00:00+03:00';
  let seq = 9000;
  const eid = (): string => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

  it('summary/readings/uncounted carry the golden columns and correct numbers', async () => {
    const tk = await mkTask();
    expect(
      (await upload(admin, `/tasks/${tk.id}/cycle-import?mode=apply`, cycleCsv, 'text/csv')).status,
    ).toBe(200);
    const fresh = (await as(admin).get(`/tasks/${tk.id}`)).body.data;
    expect((await as(admin).post(`/tasks/${tk.id}/start`, { version: fresh.version })).status).toBe(
      200,
    );
    const photo = await request(app)
      .post('/api/v1/files?purpose=damage_photo')
      .set('Authorization', `Bearer ${emp.token}`)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]));
    const scans = await as(emp.token).post(`/tasks/${tk.id}/scans`, {
      events: [
        // صندوقان ×24 = 48 ثم عبوتان = 50 من أصل 100. Two boxes x24 = 48, plus two singles = 50 of 100.
        { id: eid(), kind: 'count', barcode: '6281000000028', quantity: '2', scannedAt: NOW },
        { id: eid(), kind: 'count', barcode: '6281000000011', quantity: '2', scannedAt: NOW },
        {
          id: eid(),
          kind: 'damaged',
          barcode: '6281000000011',
          quantity: '5',
          photoFileId: photo.body.data.id,
          scannedAt: NOW,
        },
      ],
    });
    expect(scans.status, JSON.stringify(scans.body)).toBe(200);

    const summary = await download(admin, `/tasks/${tk.id}/reports/summary`);
    expect(summary.status).toBe(200);
    expect(summary.headers['content-type']).toContain('spreadsheetml');
    expect(summary.headers['content-disposition']).toContain(
      `task-${tk.taskNo}-summary-report.xlsx`,
    );
    const sRows = readXlsx(summary.body as Buffer);
    const header = sRows.find((r) => r.cells[0] === 'رمز المادة');
    expect(header?.cells).toHaveLength(16);
    const water = sRows.find((r) => r.cells[1] === '6281000000011');
    expect(water?.cells[0]).toBe('2055');
    expect(water?.cells[7]).toBe('100');
    expect(water?.cells[8]).toBe('50');
    expect(water?.cells[9]).toBe('-50');
    expect(water?.cells[10]).toBe('-50');
    expect(water?.cells[12]).toBe('نقص');
    expect(water?.cells[13]).toBe('5');
    expect(water?.cells[14]).toBe('2');

    const readings = await download(admin, `/tasks/${tk.id}/reports/readings`);
    const rRows = readXlsx(readings.body as Buffer);
    expect(rRows[0]?.cells).toHaveLength(11);
    const pack = rRows.find((r) => r.cells[0] === '6281000000028');
    expect(pack?.cells[5]).toBe('صندوق');
    expect(pack?.cells[6]).toBe('2');
    expect(pack?.cells[7]).toBe('48');
    expect(pack?.cells[8]).toBe('سليم');
    expect(rRows.some((r) => r.cells[8] === 'تالف')).toBe(true);

    const uncounted = await download(admin, `/tasks/${tk.id}/reports/uncounted`);
    const uRows = readXlsx(uncounted.body as Buffer);
    expect(uRows[0]?.cells).toHaveLength(9);
    // البسكويت بصفر حقيقي والعصير 50 لم يُجردا. The true-zero biscuit and the 50 juice are uncounted.
    expect(uRows.some((r) => r.cells[1] === '6281000000035' && r.cells[6] === '0')).toBe(true);
    expect(uRows.some((r) => r.cells[1] === '6281000000042' && r.cells[6] === '50')).toBe(true);
    expect(uRows.some((r) => r.cells[1] === '6281000000011')).toBe(false);

    const combined = await download(admin, `/tasks/${tk.id}/reports/combined`);
    expect(combined.status).toBe(200);
    const zip = (combined.body as Buffer).toString('latin1');
    expect(zip).toContain('xl/worksheets/sheet1.xml');
    expect(zip).toContain('xl/worksheets/sheet3.xml');
    const single = (summary.body as Buffer).toString('latin1');
    expect(single).not.toContain('xl/worksheets/sheet2.xml');
  });

  it('live summary without a linked snapshot is refused; readings still export', async () => {
    const tk = await mkTask();
    const fresh = (await as(admin).get(`/tasks/${tk.id}`)).body.data;
    await as(admin).post(`/tasks/${tk.id}/start`, { version: fresh.version });
    await as(emp.token).post(`/tasks/${tk.id}/scans`, {
      events: [
        { id: eid(), kind: 'count', barcode: '6281000000011', quantity: '3', scannedAt: NOW },
      ],
    });
    const summary = await download(admin, `/tasks/${tk.id}/reports/summary`);
    expect(summary.status).toBe(409);
    const readings = await download(admin, `/tasks/${tk.id}/reports/readings`);
    expect(readings.status).toBe(200);
  });
});
