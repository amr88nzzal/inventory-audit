import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { DEMO_COMPANY_CODE, DEMO_ITEMS, DEMO_PASSWORD, DEMO_WORKFLOW } from '@inventory/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { seedDemoWorkflow } from './demo-workflow';
import { seedDemo } from './modules/demo';
import { testConfig } from './testing/test-config';
import { createTestDb } from './testing/test-db';
import type { TestDb } from './testing/test-db';

interface Meta {
  frozen?: boolean;
  [key: string]: unknown;
}
interface LoginUser {
  id: string;
  mustChangePassword: boolean;
}

let t: TestDb;
let server: Server;
let base: string;
let token: string;
const T = DEMO_WORKFLOW.titles;
const P = DEMO_WORKFLOW.pending;

const api = async <D = unknown>(path: string, tk = token): Promise<{ data: D; meta: Meta }> => {
  const res = await fetch(`${base}/api/v1${path}`, { headers: { authorization: `Bearer ${tk}` } });
  const json = (await res.json()) as { data: D; meta: Meta };
  expect(res.status, `${path} ${JSON.stringify(json)}`).toBe(200);
  return json;
};
const login = async (username: string): Promise<{ accessToken: string; user: LoginUser }> => {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ companyCode: DEMO_COMPANY_CODE, username, password: DEMO_PASSWORD }),
  });
  return ((await res.json()) as { data: { accessToken: string; user: LoginUser } }).data;
};
interface TaskRow {
  id: string;
  title: string;
  status: string;
  blindCount: boolean;
  startsAt: string | null;
}
const taskOf = async (title: string): Promise<TaskRow> => {
  const list = (await api<TaskRow[]>('/tasks?pageSize=100')).data;
  const found = list.find((x) => x.title === title);
  if (!found) throw new Error(`task ${title} missing`);
  return found;
};

let first: Awaited<ReturnType<typeof seedDemoWorkflow>>;

beforeAll(async () => {
  t = await createTestDb();
  const app = createApp({ db: t.db, config: testConfig() });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await seedDemo({ db: t.db, logN: 10 });
  first = await seedDemoWorkflow(base);
  token = (await login('demo.admin')).accessToken;
}, 60_000);
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await t.cleanup();
});

describe('demo workflow data', () => {
  it('creates the six tasks and five registered pending items', () => {
    expect(first.tasks.sort()).toEqual(
      [T.running, T.closed, T.cancelled, T.blind, T.branchDraft, T.scopedPack].sort(),
    );
    expect(first.pending).toHaveLength(5);
  });

  it('is repeat-safe: a second run creates nothing and duplicates nothing', async () => {
    const second = await seedDemoWorkflow(base);
    expect(second.tasks).toEqual([]);
    expect(second.pending).toEqual([]);
    expect(second.skipped.length).toBe(11);
    const tasks = (await api<TaskRow[]>('/tasks?pageSize=100')).data;
    expect(tasks.filter((x) => x.title === T.running)).toHaveLength(1);
  });

  it('tasks cover every state, a blind count and a future-dated draft', async () => {
    expect((await taskOf(T.running)).status).toBe('in_progress');
    expect((await taskOf(T.closed)).status).toBe('closed');
    expect((await taskOf(T.cancelled)).status).toBe('cancelled');
    const blind = await taskOf(T.blind);
    expect(blind).toMatchObject({ status: 'in_progress', blindCount: true });
    const draft = await taskOf(T.branchDraft);
    expect(draft.status).toBe('draft');
    expect(new Date(draft.startsAt!).getTime()).toBeGreaterThan(Date.now());
  });

  it('the running task has every kind of result, a void, an alias count and an unknown barcode', async () => {
    const task = await taskOf(T.running);
    const res = await api<
      {
        barcode: string;
        status: string;
        counted: string;
        theoretical: string;
        flaggedForRecount: boolean;
        recountPending: boolean;
      }[]
    >(`/tasks/${task.id}/results?pageSize=100`);
    const row = (n: number) => res.data.find((r) => r.barcode === DEMO_ITEMS[n]!.barcode)!;
    // الباركود البديل + الأصلي = 120 (مطابق). Alias + original barcode = 120 (a match).
    expect(row(0)).toMatchObject({ counted: '120', status: 'match' });
    // نقص 30 من 36 أُعيد عدّه فصار 36 (مطابق)، أما الزيادة والصنف غير المعدود فإعادة عدّهما معلّقة.
    // A shortage of 30 vs 36 was recounted to 36 (a match); the surplus and the uncounted item still await their recount.
    expect(row(1)).toMatchObject({ counted: '36', status: 'match' });
    expect(row(2)).toMatchObject({ counted: '52', status: 'over', recountPending: true });
    expect(row(3).flaggedForRecount).toBe(false); // ضمن التفاوت. Within tolerance.
    expect(row(4)).toMatchObject({ counted: '15.5', status: 'match' }); // كسور. Decimals.
    expect(row(5)).toMatchObject({ counted: '80', status: 'match' }); // بعد إبطال 800. After voiding 800.
    expect(row(6)).toMatchObject({ counted: '0', status: 'short', recountPending: true }); // لم يُعدّ. Never counted.
    const unk = await api<{ barcode: string; quantity: string }[]>(
      `/tasks/${task.id}/results/unknown`,
    );
    expect(unk.data).toEqual([
      expect.objectContaining({ barcode: DEMO_WORKFLOW.unknownCounted, quantity: '3' }),
    ]);
    const scans = await api<
      { kind: string; barcode: string | null; locationCode: string | null }[]
    >(`/tasks/${task.id}/scans?pageSize=100`);
    expect(scans.data.some((s) => s.kind === 'void')).toBe(true);
    expect(scans.data.some((s) => s.locationCode === 'A-01')).toBe(true);
    // العدّ فعلاً بالباركود البديل لا بالأصلي. The count really went through the alias, not the original barcode.
    expect(scans.data.some((s) => s.barcode === DEMO_WORKFLOW.alias)).toBe(true);
  });

  it('a recount is requested from the second reviewer and one item is already recounted', async () => {
    const task = await taskOf(T.running);
    const rec = await api<unknown[]>(`/tasks/${task.id}/recounts?pageSize=100`);
    expect(rec.data.length).toBeGreaterThan(0);
    const a3 = await login('demo.auditor3');
    const mine = await api<unknown[]>(`/tasks/${task.id}/my-recounts`, a3.accessToken);
    expect(Array.isArray(mine.data)).toBe(true);
  });

  it('the closed task has frozen results', async () => {
    const task = await taskOf(T.closed);
    const res = await api<{ barcode: string; counted: string }[]>(
      `/tasks/${task.id}/results?pageSize=100`,
    );
    expect(res.meta.frozen).toBe(true);
    expect(res.data.find((r) => r.barcode === DEMO_ITEMS[1]!.barcode)!.counted).toBe('27');
  });

  it('pending items cover every decision and carry their photos', async () => {
    const list = (
      await api<
        { barcode: string; status: string; productPhotoId: string | null; itemId: string | null }[]
      >('/pending-items?pageSize=100')
    ).data;
    const by = (b: string) => list.find((x) => x.barcode === b)!;
    expect(by(P.waiting.barcode)).toMatchObject({ status: 'pending' });
    expect(by(P.waiting.barcode).productPhotoId).not.toBeNull();
    expect(by(P.approve.barcode)).toMatchObject({ status: 'approved' });
    expect(by(P.reject.barcode)).toMatchObject({ status: 'rejected' });
    expect(by(P.link.barcode)).toMatchObject({ status: 'approved' });
    expect(by(P.branch.barcode)).toMatchObject({ status: 'pending' });
    // الاعتماد أنشأ صنفاً والربط أضاف باركوداً بديلاً. Approval made an item; linking added an alias.
    const items = (
      await api<{ barcode: string; barcodes: { barcode: string }[] }[]>('/items?pageSize=100')
    ).data;
    expect(items.some((i) => i.barcode === P.approve.barcode)).toBe(true);
    const first0 = items.find((i) => i.barcode === DEMO_ITEMS[0]!.barcode)!;
    expect(first0.barcodes.map((b) => b.barcode).sort()).toEqual(
      [DEMO_WORKFLOW.alias, P.link.barcode].sort(),
    );
  });

  it('scoped pack task proves 2x24+3x12+5=89, damaged apart, hidden counted and true zero', async () => {
    const task = await taskOf(T.scopedPack);
    const res = await api<
      { barcode: string; counted: string; theoretical: string; damaged: string; status: string }[]
    >(`/tasks/${task.id}/results?pageSize=100`);
    const row = (barcode: string) => res.data.find((r) => r.barcode === barcode)!;
    expect(row(DEMO_ITEMS[1]!.barcode)).toMatchObject({
      counted: '89',
      theoretical: '89',
      damaged: '12',
      status: 'match',
    });
    expect(row(DEMO_ITEMS[13]!.barcode)).toMatchObject({ counted: '7', theoretical: '7' });
    expect(row(DEMO_ITEMS[14]!.barcode)).toMatchObject({
      counted: '0',
      theoretical: '0',
      status: 'match',
    });
    const pending = (
      await api<
        {
          barcode: string;
          quantity: string | null;
          taskTitle: string | null;
          locationCode: string | null;
        }[]
      >('/pending-items?pageSize=100')
    ).data.find((x) => x.barcode === DEMO_WORKFLOW.scopedUnknown)!;
    expect(pending).toMatchObject({
      quantity: '4',
      taskTitle: T.scopedPack,
      locationCode: 'A-01',
    });
  });

  it('the new-hire account must change its temporary password', async () => {
    const r = await login('demo.newhire');
    expect(r.user.mustChangePassword).toBe(true);
  });

  it('the second auditor sees only her branch tasks (scope)', async () => {
    const a2 = await login('demo.auditor2');
    const tasks = (await api<TaskRow[]>('/tasks?pageSize=100', a2.accessToken)).data;
    expect(tasks.map((x) => x.title).sort()).toEqual([T.blind, T.branchDraft].sort());
  });
});
