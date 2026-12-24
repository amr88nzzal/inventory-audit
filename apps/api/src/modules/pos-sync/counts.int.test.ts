import { posCountResultSchema } from '@inventory/shared';
import type { Permission, PosCountPayload } from '@inventory/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { newId, withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

// إرسال نتائج مهمة مغلقة ضد نقطة بيع وهمية تتصرف كالعقد: معرّف مكرر يعيد الجلسة نفسها، والملغاة تُرسَل من جديد.
// Sending a closed task's results against a fake POS that follows the contract: a repeated id returns the same
// session, and a cancelled one can be sent again.

const PASSWORD = 'correct-horse-battery-9';
const KEY = 'pos-test-key-9876';
const WH = newId();
const EXT = { milk: newId(), tea: newId(), red: newId(), bread: newId() };
let t: TestDb;
let app: ReturnType<typeof createApp>;
let coA: string;
let admin: string;
let other: string;
let counter: { token: string; id: string };
let syncOnly: string;
let warehouseId: string;
const items: Record<string, string> = {};

const pos = {
  sessions: new Map<string, { status: string; documentNumber: string | null }>(),
  received: [] as PosCountPayload[],
  mode: 'ok' as 'ok' | 'down' | 'lost' | 'read-only',
  skip: [] as { itemId: string; variantId: string | null }[],
};
const fakePos = (async (url: string, init?: RequestInit) => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const path = new URL(String(url)).pathname.replace('/api/v1/integration', '');
  if (pos.mode === 'down') throw new Error('offline');
  if (pos.mode === 'read-only') return json({ error: { code: 'SCOPE_REQUIRED' } }, 403);
  if (init?.method === 'POST' && path === '/count-sessions') {
    const body = JSON.parse(String(init.body)) as PosCountPayload;
    pos.received.push(body);
    if (!pos.sessions.has(body.id))
      pos.sessions.set(body.id, { status: 'open', documentNumber: null });
    // وصل الطلب وضاع الرد. The request arrived but the response was lost.
    if (pos.mode === 'lost') throw new Error('reset');
    return json({ data: { id: body.id, ...pos.sessions.get(body.id), skipped: pos.skip } }, 201);
  }
  const id = path.split('/')[2]!;
  const s = pos.sessions.get(id);
  return s ? json({ data: { id, ...s } }) : json({ error: { code: 'NOT_FOUND' } }, 404);
}) as typeof fetch;

const as = (token: string) => ({
  get: (url: string) => request(app).get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  put: (url: string, body: object) =>
    request(app).put(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  post: (url: string, body: object = {}) =>
    request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
});
const makeUser = async (
  companyId: string,
  code: string,
  username: string,
  perms: Permission[] | null,
) => {
  const id = await seedLoginUser(t.db, companyId, username, PASSWORD);
  await withTenant(t.db, { companyId }, async ({ trx }) => {
    const role = perms
      ? await ensureRole(
          trx,
          companyId,
          { name: `r-${username}`, description: '', permissions: perms },
          null,
        )
      : await ensureAdminRole(trx, companyId, null);
    await ensureUserRole(trx, companyId, id, role, null);
  });
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ companyCode: code, username, password: PASSWORD });
  expect(res.status).toBe(200);
  return { id, token: res.body.data.accessToken as string };
};
const link = (type: 'warehouse' | 'item', external: string, local: string) =>
  t.db
    .insertInto('pos_entity_links')
    .values({
      id: newId(),
      company_id: coA,
      entity_type: type,
      external_id: external,
      external_code: null,
      local_id: local,
      local_name: null,
      content_hash: 'x',
    })
    .execute();
const scan = (barcode: string, quantity: string, scannedAt: string, extra: object = {}) => ({
  id: newId(),
  kind: 'count',
  barcode,
  quantity,
  scannedAt,
  ...extra,
});

const running = async (csv: string, extra: object = {}, wh = warehouseId): Promise<string> => {
  const created = await as(admin).post('/tasks', {
    title: 'جرد نهاية السنة',
    warehouseId: wh,
    assigneeIds: [counter.id],
    ...extra,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.data.id as string;
  const up = await request(app)
    .post(`/api/v1/tasks/${id}/balances?mode=apply`)
    .set('Authorization', `Bearer ${admin}`)
    .set('Content-Type', 'text/csv')
    .send(csv);
  expect(up.status, JSON.stringify(up.body)).toBe(200);
  const { version } = (await as(admin).get(`/tasks/${id}`)).body.data as { version: number };
  expect((await as(admin).post(`/tasks/${id}/start`, { version })).status).toBe(200);
  return id;
};
const scans = async (id: string, events: object[]) => {
  const res = await as(counter.token).post(`/tasks/${id}/scans`, { events });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const close = async (id: string) => {
  const { version } = (await as(admin).get(`/tasks/${id}`)).body.data as { version: number };
  const res = await request(app)
    .post(`/api/v1/tasks/${id}/close`)
    .set('Authorization', `Bearer ${admin}`)
    .set('Idempotency-Key', newId())
    .send({ version, acknowledgeFlagged: true });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const closedMilk = async (): Promise<string> => {
  const id = await running('barcode,quantity\nMILK,10\n');
  await scans(id, [scan('MILK', '8', '2026-12-23T08:00:00Z')]);
  await close(id);
  return id;
};
const send = (id: string, token = admin) => as(token).post(`/pos-sync/tasks/${id}/counts`);
const view = (id: string, token = admin) => as(token).get(`/pos-sync/tasks/${id}/counts`);

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig(), posFetch: fakePos });
  coA = await seedCompany(t.db, 'شركة أ', 'send-a');
  const coB = await seedCompany(t.db, 'شركة ب', 'send-b');
  admin = (await makeUser(coA, 'send-a', 'admin', null)).token;
  other = (await makeUser(coB, 'send-b', 'admin', null)).token;
  counter = await makeUser(coA, 'send-a', 'counter', [
    'inventory.task.read',
    'inventory.task.scan',
    'inventory.file.upload',
  ]);
  syncOnly = (await makeUser(coA, 'send-a', 'sync', ['inventory.pos.sync', 'inventory.task.read']))
    .token;
  const wh = await as(admin).post('/warehouses', { code: 'MAIN', name: 'الرئيسي' });
  warehouseId = wh.body.data.id as string;
  for (const code of ['MILK', 'TEA-R', 'BREAD', 'LOCAL']) {
    const res = await as(admin).post('/items', { barcode: code, name: `صنف ${code}` });
    expect(res.status).toBe(201);
    items[code] = res.body.data.id as string;
  }
  await link('warehouse', WH, warehouseId);
  await link('item', EXT.milk, items['MILK']!);
  await link('item', `${EXT.tea}:${EXT.red}`, items['TEA-R']!);
  await link('item', EXT.bread, items['BREAD']!);
  const saved = await as(admin).put('/pos-sync/connection', {
    baseUrl: 'https://pos.example.com',
    apiKey: KEY,
    enabled: true,
  });
  expect(saved.status).toBe(200);
});
beforeEach(() => {
  pos.sessions.clear();
  pos.received = [];
  pos.mode = 'ok';
  pos.skip = [];
});
afterAll(async () => {
  await t.cleanup();
});

describe('sending closed-task results to the POS', () => {
  it('sends the frozen count with the last effective scan, leaves out uncounted and unlinked items', async () => {
    const id = await running('barcode,quantity\nMILK,10\nTEA-R,5\nBREAD,4\nLOCAL,1\n');
    const mistake = scan('MILK', '50', '2026-12-23T11:00:00Z');
    await scans(id, [
      scan('MILK', '3', '2026-12-23T08:00:00Z'),
      scan('MILK', '5', '2026-12-23T09:30:00Z'),
      mistake,
      scan('TEA-R', '5', '2026-12-23T10:00:00Z'),
      scan('LOCAL', '1', '2026-12-23T10:00:00Z'),
      scan('GHOST', '2', '2026-12-23T10:00:00Z'),
    ]);
    await scans(id, [
      { id: newId(), kind: 'void', voidsId: mistake.id, scannedAt: '2026-12-23T11:01:00Z' },
    ]);
    expect((await send(id)).body.error.code).toBe('TASK_NOT_CLOSED');
    await close(id);
    expect((await view(id)).body.data).toMatchObject({ available: true, status: null });

    pos.skip = [{ itemId: EXT.tea, variantId: EXT.red }];
    const res = await send(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(pos.received).toHaveLength(1);
    const body = pos.received[0]!;
    expect(body).toMatchObject({ warehouseId: WH, partial: false });
    expect(body.name).toMatch(/^جرد #\d+ جرد نهاية السنة$/);
    const byItem = [...body.lines].sort((a, b) => Number(b.quantityBase) - Number(a.quantityBase));
    expect(byItem).toEqual([
      {
        itemId: EXT.milk,
        variantId: null,
        quantityBase: '8',
        countedAt: '2026-12-23T09:30:00.000Z',
        countedBy: expect.any(String),
      },
      expect.objectContaining({ itemId: EXT.tea, variantId: EXT.red, quantityBase: '5' }),
    ]);
    expect(res.body.data).toMatchObject({
      status: 'open',
      items: 1,
      skipped: ['صنف LOCAL', 'صنف TEA-R'],
    });
    expect(res.body.data.sentAt).toBeTruthy();
  });

  it('uses the recount round, sends a damaged-only item as zero, and marks a scoped task partial', async () => {
    const id = await running('barcode,quantity\nMILK,10\nBREAD,4\n', {
      scopeItemIds: [items['MILK'], items['BREAD']],
    });
    const file = await request(app)
      .post('/api/v1/files?purpose=damage_photo')
      .set('Authorization', `Bearer ${counter.token}`)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]));
    expect(file.status).toBe(201);
    await scans(id, [
      scan('MILK', '7', '2026-12-23T12:00:00Z'),
      scan('BREAD', '4', '2026-12-23T08:00:00Z', {
        kind: 'damaged',
        photoFileId: file.body.data.id,
      }),
    ]);
    // جولة ثانية بساعة هاتف متأخرة: الوقت يتبع الجولة السارية لا أحدث وقت. A second round from a phone whose clock is
    // behind: the time follows the effective round, not the latest timestamp.
    await t.db
      .insertInto('audit_records')
      .values({
        id: newId(),
        company_id: coA,
        task_id: id,
        user_id: counter.id,
        kind: 'count',
        item_id: items['MILK']!,
        barcode: 'MILK',
        quantity: '9',
        base_quantity: '9',
        round: 2,
        scanned_at: new Date('2026-12-23T11:00:00Z'),
      } as never)
      .execute();
    await close(id);
    expect((await send(id)).status).toBe(200);
    const body = pos.received[0]!;
    expect(body.partial).toBe(true);
    const line = (itemId: string) => body.lines.find((l) => l.itemId === itemId);
    expect(line(EXT.milk)).toMatchObject({
      quantityBase: '9',
      countedAt: '2026-12-23T11:00:00.000Z',
    });
    expect(line(EXT.bread)).toMatchObject({ quantityBase: '0' });
  });

  it('a lost response is retried with the same session id, and a delivered count is not sent twice', async () => {
    const id = await closedMilk();
    pos.mode = 'lost';
    const lost = await send(id);
    expect(lost.status).toBe(502);
    expect((await view(id)).body.data).toMatchObject({ status: 'pending', sentAt: null });
    pos.mode = 'ok';
    expect((await send(id)).body.data.status).toBe('open');
    expect(new Set(pos.received.map((r) => r.id)).size).toBe(1);
    expect(pos.sessions.size).toBe(1);

    await send(id);
    expect(pos.received).toHaveLength(2);
  });

  it('follows approval over there, and allows a new session only after a cancellation', async () => {
    const id = await closedMilk();
    await send(id);
    const first = pos.received[0]!.id;
    pos.sessions.set(first, { status: 'cancelled', documentNumber: null });
    expect((await view(id)).body.data.status).toBe('cancelled');
    expect((await send(id)).body.data.status).toBe('open');
    const second = pos.received[1]!.id;
    expect(second).not.toBe(first);

    // نقطة البيع غير متاحة: آخر حالة معروفة. The POS is unreachable: the last known state.
    pos.mode = 'down';
    expect((await view(id)).body.data.status).toBe('open');
    pos.mode = 'ok';
    pos.sessions.set(second, { status: 'closed', documentNumber: 'CNT-000009' });
    expect((await view(id)).body.data).toMatchObject({
      status: 'closed',
      documentNumber: 'CNT-000009',
    });
    await send(id);
    expect(pos.received).toHaveLength(2);
  });

  it('explains a read-only key, logs the failure, and leaves the task sendable', async () => {
    const id = await closedMilk();
    pos.mode = 'read-only';
    const res = await send(id);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('POS_SCOPE_REQUIRED');
    const [run] = (await as(admin).get('/pos-sync/runs')).body.data;
    expect(run).toMatchObject({ kind: 'counts', status: 'failed' });
    pos.mode = 'ok';
    expect((await send(id)).status).toBe(200);
  });

  it('is unavailable for an unlinked warehouse', async () => {
    const wh = await as(admin).post('/warehouses', { code: 'LOOSE', name: 'غير مربوط' });
    const id = await running('barcode,quantity\nMILK,1\n', {}, wh.body.data.id as string);
    await scans(id, [scan('MILK', '1', '2026-12-23T08:00:00Z')]);
    await close(id);
    expect((await view(id)).body.data).toMatchObject({ available: false, status: null });
    expect((await send(id)).body.error.code).toBe('POS_WAREHOUSE_UNLINKED');
    expect(pos.received).toEqual([]);
  });

  it('needs both permissions and stays inside the company', async () => {
    const id = await closedMilk();
    for (const call of [view, send]) {
      expect((await call(id, syncOnly)).status).toBe(403);
      expect((await call(id, counter.token)).status).toBe(403);
      expect((await call(id, other)).status).toBe(404);
    }
    expect((await send('nope')).status).toBe(404);
    expect(pos.received).toEqual([]);
  });

  it('accepts the POS response shape with reasons', () => {
    const parsed = posCountResultSchema.parse({
      id: newId(),
      status: 'open',
      documentNumber: null,
      skipped: [{ itemId: EXT.milk, variantId: null, reason: 'not_found' }],
    });
    expect(parsed.skipped).toEqual([{ itemId: EXT.milk, variantId: null }]);
  });
});
