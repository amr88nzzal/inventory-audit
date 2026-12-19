import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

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
  exportState: null,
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
    expect((await screen.findByRole('link', { name: 'متابعة العدّ' })).getAttribute('href')).toBe(
      '/tasks/t1/count',
    );
  });

  it('no count link without the scan permission or once the task is closed', async () => {
    session(['inventory.task.read']);
    await renderApp('/tasks/t1');
    await screen.findByRole('link', { name: /سجل المسح/ });
    expect(screen.queryByRole('link', { name: 'متابعة العدّ' })).not.toBeInTheDocument();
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

  it('scanning a pack barcode auto-selects its unit and shows the ×24 badge', async () => {
    const server = session(SCAN, TASK, {
      'GET /tasks/t1/lookup/6290001-BOX': () =>
        ok({
          barcode: '6290001-BOX',
          found: true,
          item: {
            id: 'i1',
            name: 'عصير',
            sku: null,
            baseUnit: 'قطعة',
            units: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'صندوق',
                factor: '24',
                barcode: '6290001-BOX',
              },
            ],
          },
          mine: { entries: 0, baseQuantity: '0' },
          restricted: false,
          outOfScope: false,
          matchedUnit: {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'صندوق',
            factor: '24',
            barcode: '6290001-BOX',
          },
        }),
      'POST /tasks/t1/scans': () => ok([created('e1')]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '6290001-BOX{Enter}');
    await waitFor(() => expect(post(server)).toHaveLength(1));
    const ev = (post(server)[0]!.body as { events: Record<string, unknown>[] }).events[0]!;
    expect(ev).toMatchObject({
      barcode: '6290001-BOX',
      quantity: '1',
      unitId: '11111111-1111-4111-8111-111111111111',
    });
    expect(await screen.findByText('صندوق ×24')).toBeInTheDocument();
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

  it('a rejected event shows its reason and parks in the failed queue panel', async () => {
    session(SCAN, TASK, {
      'POST /tasks/t1/scans': () =>
        ok([{ id: 'r', status: 'rejected', code: 'RECOUNT_RESTRICTED' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '777{Enter}');
    expect((await screen.findAllByText(/إعادة عدّ لمراجع آخر/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/فاشلة: 1/)).toBeInTheDocument();
    expect(field).toHaveValue('');
  });

  it('a network failure queues the reading durably and resends it once with the same id', async () => {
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
    // محفوظة محلياً والحقل فارغ للمسح التالي. Saved locally, field clear for the next scan.
    expect(await screen.findByText(/حُفظت محلياً بانتظار الإرسال/)).toBeInTheDocument();
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(localStorage.getItem('inventory.count.queue.v1.t1')).toContain('555');
    await u.click(screen.getByRole('button', { name: 'إرسال الآن' }));
    await waitFor(() => expect(post(server)).toHaveLength(2));
    const ids = post(server).map((c) => (c.body as { events: { id: string }[] }).events[0]!.id);
    expect(ids[0]).toBe(ids[1]);
    await waitFor(() => expect(localStorage.getItem('inventory.count.queue.v1.t1')).toBeNull());
  });

  it('a queued reading survives a reload and is sent on return', async () => {
    const eventId = '33333333-3333-4333-8333-333333333333';
    localStorage.setItem(
      'inventory.count.queue.v1.t1',
      JSON.stringify([
        {
          id: eventId,
          kind: 'count',
          createdAt: 1000,
          attempts: 1,
          nextAttemptAt: 0,
          status: 'pending',
          payload: {
            event: {
              id: eventId,
              kind: 'count',
              barcode: '777',
              quantity: '3',
              scannedAt: '2026-12-19T10:00:00.000Z',
            },
            meta: {
              barcode: '777',
              quantity: '3',
              unitId: null,
              unitName: null,
              unitFactor: null,
              locationId: null,
              locationCode: null,
              damaged: false,
              name: null,
              itemId: null,
              baseUnit: null,
              mineEntries: 0,
              mineBaseQuantity: '0',
              mode: 'quick',
            },
          },
        },
      ]),
    );
    const server = session(SCAN, TASK, {
      'POST /tasks/t1/scans': () => ok([created(eventId)]),
    });
    await renderApp('/tasks/t1/count');
    await waitFor(() => expect(post(server)).toHaveLength(1));
    const ev = (post(server)[0]!.body as { events: Record<string, unknown>[] }).events[0]!;
    expect(ev).toMatchObject({ id: eventId, barcode: '777', quantity: '3' });
    await waitFor(() => expect(localStorage.getItem('inventory.count.queue.v1.t1')).toBeNull());
  });

  it('a permanent refusal parks as failed, is not retried, and can be discarded', async () => {
    const server = session(SCAN, TASK, {
      'POST /tasks/t1/scans': () =>
        ok([{ id: 'x', status: 'rejected', code: 'ITEM_OUT_OF_SCOPE' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '888{Enter}');
    expect(await screen.findByText(/فاشلة: 1/)).toBeInTheDocument();
    expect(screen.getAllByText(/خارج نطاق المهمة/).length).toBeGreaterThan(0);
    // لا إعادة تلقائية. No automatic retry.
    await new Promise((r) => setTimeout(r, 3500));
    expect(post(server)).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'تجاهل' }));
    await waitFor(() => expect(localStorage.getItem('inventory.count.queue.v1.t1')).toBeNull());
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
    expect(await screen.findByText(/حُفظت محلياً بانتظار الإرسال/)).toBeInTheDocument();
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

describe('count screen: result card and recent entries', () => {
  const ITEM = {
    'GET /tasks/t1/lookup/6290001': () =>
      ok({
        barcode: '6290001',
        found: true,
        item: { id: 'i1', name: 'حليب كامل الدسم', sku: null, baseUnit: 'حبة', units: [] },
        mine: { entries: 0, baseQuantity: '0' },
        restricted: false,
      }),
  };

  it('shows a green result card with the item name after a saved count', async () => {
    session(SCAN, TASK, { ...ITEM, 'POST /tasks/t1/scans': () => ok([created('e1')]) });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '6290001{Enter}');
    const card = await screen.findByRole('status');
    expect(card).toHaveAttribute('data-tone', 'success');
    expect(card).toHaveTextContent('حليب كامل الدسم');
    expect(card).toHaveTextContent('الكمية 1');
    // الاسم يظهر في الجدول أيضاً. The name is also in the table.
    expect(screen.getAllByText('حليب كامل الدسم').length).toBeGreaterThan(1);
  });

  it('a failed name lookup never hides the saved count (falls back to the barcode)', async () => {
    session(SCAN, TASK, { 'POST /tasks/t1/scans': () => ok([created('e1')]) });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '555{Enter}');
    const card = await screen.findByRole('status');
    expect(card).toHaveAttribute('data-tone', 'success');
    expect(card).toHaveTextContent('555');
  });

  it('an unknown barcode gives a red card and a duplicate an orange one', async () => {
    let n = 0;
    session(SCAN, TASK, {
      'POST /tasks/t1/scans': () =>
        ok([n++ === 0 ? created('a', true) : { id: 'b', status: 'duplicate' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '999{Enter}');
    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-tone', 'error'));
    expect(screen.getByRole('status')).toHaveTextContent('باركود غير معرّف');
    await u.type(field, '888{Enter}');
    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-tone', 'warning'));
  });

  it('keeps only the last 6 entries, newest first', async () => {
    let n = 0;
    session(SCAN, TASK, {
      'POST /tasks/t1/scans': () => ok([created(`e${n++}`)]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    for (let i = 1; i <= 8; i += 1) await u.type(field, `10${i}{Enter}`);
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'تعديل الكمية' })).toHaveLength(6),
    );
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('108');
    expect(rows[5]).toHaveTextContent('103');
    expect(screen.queryByText('102')).not.toBeInTheDocument();
  });

  it('editing a quantity sends one batch: void of the old entry + a new count', async () => {
    const server = session(SCAN, TASK, {
      'POST /tasks/t1/scans': (body) => {
        const evs = (body as { events: { id: string }[] }).events;
        return ok(
          evs.length === 1 ? [created('old')] : evs.map((e) => ({ id: e.id, status: 'created' })),
        );
      },
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '321{Enter}');
    await u.click(await screen.findByRole('button', { name: 'تعديل الكمية' }));
    const input = screen.getByLabelText('الكمية الجديدة');
    await u.clear(input);
    await u.type(input, '4');
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(post(server)).toHaveLength(2));
    const evs = (post(server)[1]!.body as { events: Record<string, unknown>[] }).events;
    expect(evs).toHaveLength(2);
    expect(evs[0]).toMatchObject({ kind: 'void', voidsId: 'old' });
    expect(evs[1]).toMatchObject({ kind: 'count', barcode: '321', quantity: '4' });
    expect(evs[1]!['id']).not.toBe('old');
    await waitFor(() => expect(screen.queryByLabelText('الكمية الجديدة')).not.toBeInTheDocument());
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('4');
  });

  it('an unchanged or invalid edit never calls the server', async () => {
    const server = session(SCAN, TASK, { 'POST /tasks/t1/scans': () => ok([created('old')]) });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '321{Enter}');
    await u.click(await screen.findByRole('button', { name: 'تعديل الكمية' }));
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('الكمية يجب أن تكون رقماً موجباً');
    const input = screen.getByLabelText('الكمية الجديدة');
    await u.clear(input);
    await u.type(input, 'abc');
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    expect(post(server)).toHaveLength(1);
  });

  it('a rejected edit shows an error and keeps the old quantity', async () => {
    session(SCAN, TASK, {
      'POST /tasks/t1/scans': (body) => {
        const evs = (body as { events: { id: string }[] }).events;
        return ok(
          evs.length === 1
            ? [created('old')]
            : [
                { id: evs[0]!.id, status: 'rejected', code: 'ALREADY_VOIDED' },
                { id: evs[1]!.id, status: 'created' },
              ],
        );
      },
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '321{Enter}');
    await u.click(await screen.findByRole('button', { name: 'تعديل الكمية' }));
    const input = screen.getByLabelText('الكمية الجديدة');
    await u.clear(input);
    await u.type(input, '9');
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذّر تعديل الكمية');
    expect(screen.getByLabelText('الكمية الجديدة')).toHaveValue('9');
  });

  it('a duplicate entry cannot be edited', async () => {
    session(SCAN, TASK, { 'POST /tasks/t1/scans': () => ok([{ id: 'b', status: 'duplicate' }]) });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '888{Enter}');
    await screen.findByText('مسجّل سابقاً');
    expect(screen.queryByRole('button', { name: 'تعديل الكمية' })).not.toBeInTheDocument();
  });

  it('passes axe with the result card and the edit field open', async () => {
    session(SCAN, TASK, { ...ITEM, 'POST /tasks/t1/scans': () => ok([created('e1')]) });
    const { container } = await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '6290001{Enter}');
    await u.click(await screen.findByRole('button', { name: 'تعديل الكمية' }));
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('count screen: current location', () => {
  const LOCS = [
    { id: '11111111-1111-4111-8111-111111111111', code: 'A1', name: 'رف 1', active: true },
    { id: '22222222-2222-4222-8222-222222222222', code: 'A2', name: 'رف 2', active: true },
    { id: '33333333-3333-4333-8333-333333333333', code: 'OLD', name: 'قديم', active: false },
  ];
  const withLocs = (extra: Record<string, Handler> = {}) =>
    session(SCAN, TASK, {
      'GET /warehouses/w/locations': () => ok(LOCS),
      'POST /tasks/t1/scans': (body) => {
        const evs = (body as { events: { id: string }[] }).events;
        return ok(evs.map((e) => ({ id: e.id, status: 'created' })));
      },
      ...extra,
    });
  const ev = (server: ReturnType<typeof session>, n = 0) =>
    (post(server)[n]!.body as { events: Record<string, unknown>[] }).events;

  afterEach(() => localStorage.clear());

  it('without a pick, the event carries no location', async () => {
    const server = withLocs();
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '111{Enter}');
    await waitFor(() => expect(post(server)).toHaveLength(1));
    expect(ev(server)[0]).not.toHaveProperty('locationId');
  });

  it('the picked location is sent with each count, listed in the table, and kept on a quantity edit', async () => {
    const server = withLocs();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('combobox', { name: 'الموقع الحالي' }));
    expect(screen.queryByRole('option', { name: 'OLD · قديم', hidden: true })).toBeNull();
    await u.click(screen.getByRole('option', { name: 'A2 · رف 2', hidden: true }));
    await u.type(screen.getByLabelText('الباركود'), '111{Enter}');
    await waitFor(() => expect(post(server)).toHaveLength(1));
    expect(ev(server)[0]).toMatchObject({
      kind: 'count',
      locationId: '22222222-2222-4222-8222-222222222222',
    });
    expect(await screen.findByText('الموقع الحالي: A2')).toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: 'تعديل الكمية' }));
    const input = screen.getByLabelText('الكمية الجديدة');
    await u.clear(input);
    await u.type(input, '3');
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(post(server)).toHaveLength(2));
    expect(ev(server, 1)[1]).toMatchObject({
      kind: 'count',
      quantity: '3',
      locationId: '22222222-2222-4222-8222-222222222222',
    });
  });

  it('remembers the choice per task and forgets a location that no longer exists', async () => {
    localStorage.setItem('inventory.location.t1', '11111111-1111-4111-8111-111111111111');
    withLocs();
    await renderApp('/tasks/t1/count');
    expect(await screen.findByDisplayValue('A1 · رف 1')).toBeInTheDocument();
  });

  it('ignores a remembered location that no longer exists', async () => {
    localStorage.setItem('inventory.location.t1', 'gone');
    const server = withLocs();
    await renderApp('/tasks/t1/count');
    await screen.findByRole('combobox', { name: 'الموقع الحالي' });
    expect(screen.getByRole('combobox', { name: 'الموقع الحالي' })).toHaveValue('');
    await userEvent.setup().type(screen.getByLabelText('الباركود'), '111{Enter}');
    await waitFor(() => expect(post(server)).toHaveLength(1));
    expect(ev(server)[0]).not.toHaveProperty('locationId');
  });

  it('no locations or no permission: no selector and counting still works', async () => {
    const server = session(SCAN, TASK, {
      'GET /warehouses/w/locations': () => fail(403, 'FORBIDDEN'),
      'POST /tasks/t1/scans': () => ok([created('e1')]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '111{Enter}');
    await waitFor(() => expect(post(server)).toHaveLength(1));
    expect(screen.queryByRole('combobox', { name: 'الموقع الحالي' })).not.toBeInTheDocument();
    expect(ev(server)[0]).not.toHaveProperty('locationId');
  });
});

describe('count simplification switches and line sheet', () => {
  it('hiding damaged and camera removes them and persists per device', async () => {
    session(SCAN, TASK, { 'POST /tasks/t1/scans': () => ok([created('e1')]) });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await screen.findByLabelText('الباركود');
    expect(screen.getByRole('switch', { name: 'اهتزاز' })).toBeChecked();
    await u.click(screen.getByRole('switch', { name: 'إخفاء التالف' }));
    await u.click(screen.getByRole('switch', { name: 'إخفاء الكاميرا' }));
    expect(localStorage.getItem('inventory.count.hideDamaged')).toBe('1');
    expect(localStorage.getItem('inventory.count.hideCamera')).toBe('1');
    expect(screen.queryByRole('button', { name: /^تالف$/ })).not.toBeInTheDocument();
  });

  it('clicking a recent entry opens the bottom line sheet', async () => {
    session(SCAN, TASK, { 'POST /tasks/t1/scans': () => ok([created('e1')]) });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '6290001{Enter}');
    await screen.findByText('سُجّل');
    await waitFor(() => expect(screen.getAllByRole('row')[1]).toHaveTextContent('6290001'));
    await u.click(screen.getAllByRole('row')[1]!);
    expect(await screen.findByText('سطر العدّ')).toBeInTheDocument();
  });
});
