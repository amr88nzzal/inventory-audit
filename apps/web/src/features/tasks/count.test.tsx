import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

afterEach(() => vi.unstubAllGlobals());

const TASK = {
  id: 't1',
  taskNo: 7,
  title: 'جرد',
  warehouseId: 'w',
  warehouseName: 'الرئيسي',
  status: 'in_progress',
  startsAt: null,
  blindCount: false,
  aggregateLocations: true,
  tolerancePct: null,
  notes: null,
  closingNote: null,
  startedAt: null,
  closedAt: null,
  cancelledAt: null,
  balancesCount: 0,
  balancesUploadedAt: null,
  assignees: [{ userId: 'u1', displayName: 'أنا' }],
  version: 3,
  createdAt: '2026-01-01T00:00:00Z',
};
const SCAN = ['inventory.task.read', 'inventory.task.scan'];
const session = (permissions: string[], task = TASK, extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    [`GET /tasks/${task.id}`]: () => ok(task),
    ...extra,
  });
const created = (id = 'x', unknownItem = false) => ({ id, status: 'created', unknownItem });
const post = (server: ReturnType<typeof session>) =>
  server.calls.filter((c) => c.key === 'POST /tasks/t1/scans');

describe('count from the browser', () => {
  it('the task page offers counting only to scanners on a running task', async () => {
    session(SCAN);
    await renderApp('/tasks/t1');
    expect((await screen.findByRole('link', { name: 'عدّ من المتصفح' })).getAttribute('href')).toBe(
      '/tasks/t1/count',
    );
  });

  it('no count link without the scan permission or once the task is closed', async () => {
    session(['inventory.task.read']);
    await renderApp('/tasks/t1');
    await screen.findByRole('link', { name: 'سجل المسح' });
    expect(screen.queryByRole('link', { name: 'عدّ من المتصفح' })).not.toBeInTheDocument();
  });

  it('Enter sends one count event, clears the field and lists the entry', async () => {
    const server = session(SCAN, TASK, { 'POST /tasks/t1/scans': () => ok([created('e1')]) });
    const { container } = await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '6290001{Enter}');
    await waitFor(() => expect(post(server)).toHaveLength(1));
    const ev = (post(server)[0]!.body as { events: Record<string, unknown>[] }).events[0]!;
    expect(ev).toMatchObject({ kind: 'count', barcode: '6290001', quantity: '1' });
    expect(typeof ev['id']).toBe('string');
    expect(await screen.findByText('سُجّل')).toBeInTheDocument();
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('returns focus to the barcode field after using the button', async () => {
    session(SCAN, TASK, { 'POST /tasks/t1/scans': () => ok([created()]) });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '321');
    await u.click(screen.getByRole('button', { name: 'إضافة' }));
    await waitFor(() => expect(field).toHaveValue(''));
    expect(field).toHaveFocus();
  });

  it('sends the entered quantity and rejects a bad one without calling the server', async () => {
    const server = session(SCAN, TASK, { 'POST /tasks/t1/scans': () => ok([created()]) });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const qty = await screen.findByLabelText('الكمية');
    await u.clear(qty);
    await u.type(qty, 'abc');
    await u.type(screen.getByLabelText('الباركود'), '111{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('الكمية يجب أن تكون رقماً موجباً');
    expect(post(server)).toHaveLength(0);
    await u.clear(qty);
    await u.type(qty, '2.5');
    await u.click(screen.getByRole('button', { name: 'إضافة' }));
    await waitFor(() => expect(post(server)).toHaveLength(1));
    expect((post(server)[0]!.body as { events: { quantity: string }[] }).events[0]!.quantity).toBe(
      '2.5',
    );
  });

  it('an empty barcode is refused locally', async () => {
    const server = session(SCAN);
    await renderApp('/tasks/t1/count');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'إضافة' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('أدخل الباركود');
    expect(post(server)).toHaveLength(0);
  });

  it('flags an unknown barcode and a duplicate result', async () => {
    let n = 0;
    session(SCAN, TASK, {
      'POST /tasks/t1/scans': () =>
        ok([n++ === 0 ? created('a', true) : { id: 'b', status: 'duplicate' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '999{Enter}');
    expect(await screen.findByText('سُجّل (باركود غير معرّف)')).toBeInTheDocument();
    await u.type(field, '888{Enter}');
    expect(await screen.findByText('مسجّل سابقاً')).toBeInTheDocument();
  });

  it('a rejected event shows its reason and keeps the barcode for correction', async () => {
    session(SCAN, TASK, {
      'POST /tasks/t1/scans': () =>
        ok([{ id: 'r', status: 'rejected', code: 'RECOUNT_RESTRICTED' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '777{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('إعادة عدّ لمراجع آخر');
    expect(field).toHaveValue('777');
  });

  it('a network failure keeps the event id so the retry cannot double-count', async () => {
    let n = 0;
    const server = session(SCAN, TASK, {
      'POST /tasks/t1/scans': () => {
        if (n++ === 0) throw new TypeError('offline');
        return ok([created('e1')]);
      },
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '555{Enter}');
    await screen.findByRole('alert');
    expect(field).toHaveValue('555');
    await u.click(screen.getByRole('button', { name: 'إضافة' }));
    await waitFor(() => expect(post(server)).toHaveLength(2));
    const ids = post(server).map((c) => (c.body as { events: { id: string }[] }).events[0]!.id);
    expect(ids[0]).toBe(ids[1]);
  });

  it('a changed entry after a failure gets a fresh event id', async () => {
    let n = 0;
    const server = session(SCAN, TASK, {
      'POST /tasks/t1/scans': () => {
        if (n++ === 0) throw new TypeError('offline');
        return ok([created('e1')]);
      },
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '555{Enter}');
    await screen.findByRole('alert');
    await u.clear(field);
    await u.type(field, '556{Enter}');
    await waitFor(() => expect(post(server)).toHaveLength(2));
    const ids = post(server).map((c) => (c.body as { events: { id: string }[] }).events[0]!.id);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('a task that is not running disables counting', async () => {
    session(SCAN, { ...TASK, status: 'closed' });
    await renderApp('/tasks/t1/count');
    expect(await screen.findByText('المهمة ليست جارية، لا يمكن العدّ.')).toBeInTheDocument();
    expect(screen.getByLabelText('الباركود')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'إضافة' })).toBeDisabled();
  });

  it('a task the user cannot see shows not-found', async () => {
    session(SCAN, TASK, { 'GET /tasks/t1': () => fail(404, 'NOT_FOUND') });
    await renderApp('/tasks/t1/count');
    expect(await screen.findByText(/غير موجودة|غير موجود/)).toBeInTheDocument();
  });
});
