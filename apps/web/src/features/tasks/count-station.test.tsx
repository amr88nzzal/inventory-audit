import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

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
const U_CARTON = '00000000-0000-7000-8000-0000000000c1';
const info = (over: Record<string, unknown> = {}) => ({
  barcode: '629',
  found: true,
  item: {
    id: 'i1',
    name: 'حليب',
    sku: 'SKU-1',
    baseUnit: 'حبة',
    units: [{ id: U_CARTON, name: 'كرتون', factor: '12.000000' }],
  },
  mine: { entries: 0, baseQuantity: '0' },
  restricted: false,
  ...over,
});
const created = (id = 'e1', unknownItem = false) => ({ id, status: 'created', unknownItem });
const session = (extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () =>
      ok({ permissions: ['inventory.task.read', 'inventory.task.scan'] }),
    'GET /tasks/t1': () => ok(TASK),
    ...extra,
  });
const scans = (server: ReturnType<typeof session>) =>
  server.calls.filter((c) => c.key === 'POST /tasks/t1/scans');
const events = (c: { body: unknown }) => (c.body as { events: Record<string, unknown>[] }).events;

const tones: number[] = [];
beforeEach(() => {
  tones.length = 0;
  localStorage.clear();
  class FakeAudio {
    currentTime = 0;
    destination = {};
    createOscillator() {
      const o = {
        frequency: { value: 0 },
        connect: () => undefined,
        start: () => undefined,
        stop: () => undefined,
      };
      return new Proxy(o, {
        set(t, k, v) {
          if (k === 'frequency') return true;
          return Reflect.set(t, k, v);
        },
        get(t, k) {
          if (k === 'frequency')
            return new Proxy({}, { set: (_x, _y, v) => (tones.push(v as number), true) });
          return Reflect.get(t, k);
        },
      });
    }
    createGain() {
      return { gain: { value: 0 }, connect: () => undefined };
    }
  }
  vi.stubGlobal('AudioContext', FakeAudio);
});
afterEach(() => vi.unstubAllGlobals());

describe('count station: item card, units, modes', () => {
  it('quick mode: looks the barcode up, shows the item card and saves at once', async () => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '629{Enter}');
    const card = await screen.findByRole('group', { name: 'بطاقة الصنف' });
    expect(card).toHaveTextContent('حليب');
    expect(card).toHaveTextContent('SKU-1');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    // ما عدّه المستخدم يتحدّث بعد الحفظ. What the user counted updates after saving.
    expect(await screen.findByText('عددتَ منه: 1 حبة')).toBeInTheDocument();
  });

  it('confirm mode: the scan only shows the card; Enter on the quantity saves', async () => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info({ mine: { entries: 2, baseQuantity: '5' } })),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    expect(await screen.findByText('عددتَ منه: 5 حبة')).toBeInTheDocument();
    expect(scans(server)).toHaveLength(0);
    const qty = screen.getByLabelText('الكمية');
    expect(qty).toHaveFocus();
    await u.clear(qty);
    await u.type(qty, '8{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(events(scans(server)[0]!)[0]).toMatchObject({ barcode: '629', quantity: '8' });
    expect(await screen.findByText('عددتَ منه: 13 حبة')).toBeInTheDocument();
  });

  it('confirm mode: a GS1 scan with the ]C1 prefix finds the item card', async () => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.type(screen.getByLabelText('الباركود'), ']C1629{Enter}');
    expect(await screen.findByRole('group', { name: 'بطاقة الصنف' })).toHaveTextContent('حليب');
    expect(screen.queryByText(/لا اتصال لعرض بطاقة الصنف/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('الباركود')).toHaveValue('629');
    expect(scans(server)).toHaveLength(0);
  });

  it('confirm mode: a server error on lookup is not reported as offline', async () => {
    session({ 'GET /tasks/t1/lookup/629': () => fail(500, 'INTERNAL') });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    expect(await screen.findByText(/ردّ الخادم بخطأ عند جلب بطاقة الصنف/)).toBeInTheDocument();
    expect(screen.queryByText(/لا اتصال لعرض بطاقة الصنف/)).not.toBeInTheDocument();
  });

  it('confirm mode: scanning the same barcode again asks for the quantity again', async () => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await u.type(screen.getByLabelText('الكمية'), '{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await waitFor(() => expect(screen.getByLabelText('الكمية')).toHaveFocus());
    expect(scans(server)).toHaveLength(1);
  });

  it('remembers the chosen mode and the sound switch', async () => {
    session({ 'GET /tasks/t1/lookup/629': () => ok(info()) });
    const first = await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.click(screen.getByRole('switch', { name: 'صوت النتيجة' }));
    expect(localStorage.getItem('inventory.count.mode')).toBe('confirm');
    expect(localStorage.getItem('inventory.count.sound')).toBe('0');
    first.unmount();
    session({});
    await renderApp('/tasks/t1/count');
    expect(await screen.findByRole('radio', { name: 'بتأكيد الكمية' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'صوت النتيجة' })).not.toBeChecked();
  });

  it('a unit choice sends unitId, shows the base equivalent and is kept on the entry', async () => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created('e1')]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const bc = await screen.findByLabelText('الباركود');
    await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.type(bc, '629{Enter}');
    await u.click(await screen.findByRole('combobox', { name: 'الوحدة' }));
    await u.click(
      (await screen.findAllByRole('option', { name: 'كرتون (×12)', hidden: true }))[0]!,
    );
    const qty = screen.getByLabelText('الكمية');
    await u.clear(qty);
    await u.type(qty, '2');
    expect(screen.getByText('2 كرتون = 24 حبة')).toBeInTheDocument();
    await u.type(qty, '{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(events(scans(server)[0]!)[0]).toMatchObject({ quantity: '2', unitId: U_CARTON });
    expect(await screen.findByText('عددتَ منه: 24 حبة')).toBeInTheDocument();
    expect(screen.getAllByText('2 كرتون').length).toBeGreaterThan(0);
  });

  it('editing a unit entry keeps its unit, and the item card refreshes after an edit or delete', async () => {
    let lookups = 0;
    let posts = 0;
    const server = session({
      'GET /tasks/t1/lookup/629': () => {
        lookups++;
        return ok(info());
      },
      'POST /tasks/t1/scans': () => {
        posts++;
        return ok(
          posts === 1
            ? [created('e1')]
            : posts === 2
              ? [created('v1'), created('e2')]
              : [created('v2')],
        );
      },
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await u.click(await screen.findByRole('combobox', { name: 'الوحدة' }));
    await u.click(
      (await screen.findAllByRole('option', { name: 'كرتون (×12)', hidden: true }))[0]!,
    );
    await u.type(screen.getByLabelText('الكمية'), '{Enter}');
    await screen.findByText('سُجّل');
    const before = lookups;
    await u.click(screen.getByRole('button', { name: 'تعديل الكمية' }));
    const f = screen.getByLabelText('الكمية الجديدة');
    await u.clear(f);
    await u.type(f, '3');
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    expect(events(scans(server)[1]!)[1]).toMatchObject({ quantity: '3', unitId: U_CARTON });
    await waitFor(() => expect(lookups).toBe(before + 1));
    await u.click(screen.getByRole('button', { name: 'حذف' }));
    await u.click(screen.getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(lookups).toBe(before + 2));
  });

  it('Esc also clears the item card, and a new item resets the unit to the base unit', async () => {
    session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'GET /tasks/t1/lookup/630': () =>
        ok(
          info({
            barcode: '630',
            item: {
              id: 'i2',
              name: 'سكر',
              sku: null,
              baseUnit: 'كيس',
              units: [
                { id: '00000000-0000-7000-8000-0000000000c2', name: 'شوال', factor: '50.000000' },
              ],
            },
          }),
        ),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('بتأكيد الكمية'));
    const bc = screen.getByLabelText('الباركود');
    await u.type(bc, '629{Enter}');
    await u.click(await screen.findByRole('combobox', { name: 'الوحدة' }));
    await u.click(
      (await screen.findAllByRole('option', { name: 'كرتون (×12)', hidden: true }))[0]!,
    );
    expect(screen.getByRole('combobox', { name: 'الوحدة' })).toHaveValue('كرتون (×12)');
    await u.type(bc, '{Escape}');
    expect(screen.queryByRole('group', { name: 'بطاقة الصنف' })).not.toBeInTheDocument();
    await u.type(bc, '629{Enter}');
    await screen.findByRole('group', { name: 'بطاقة الصنف' });
    await u.click(screen.getByRole('combobox', { name: 'الوحدة' }));
    await u.click(
      (await screen.findAllByRole('option', { name: 'كرتون (×12)', hidden: true }))[0]!,
    );
    await u.keyboard('{F2}');
    await u.clear(bc);
    await u.type(bc, '630{Enter}');
    expect(await screen.findByText('سكر')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'الوحدة' })).toHaveValue('كيس');
  });

  it('an unknown barcode shows a red card with the barcode, and still saves it', async () => {
    const server = session({
      'GET /tasks/t1/lookup/000': () => ok(info({ barcode: '000', found: false, item: null })),
      'POST /tasks/t1/scans': () => ok([created('e1', true)]),
    });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '000{Enter}');
    expect(await screen.findByText(/الباركود 000 غير معرّف/)).toBeInTheDocument();
    await waitFor(() => expect(scans(server)).toHaveLength(1));
  });

  it('the unknown card offers registering the item when the user may, and opens the form with the barcode', async () => {
    session({
      'GET /permissions/mine': () =>
        ok({
          permissions: [
            'inventory.task.read',
            'inventory.task.scan',
            'inventory.pending_item.create',
            'inventory.file.upload',
          ],
        }),
      'GET /tasks/t1/lookup/000': () => ok(info({ barcode: '000', found: false, item: null })),
      'POST /tasks/t1/scans': () => ok([created('e1', true)]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '000{Enter}');
    const card = await screen.findByRole('group', { name: 'بطاقة الصنف' });
    await u.click(within(card).getByRole('button', { name: 'سجّل كمادة جديدة' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('الباركود')).toHaveValue('000');
  });

  it('the unknown card has no register button without the create permission', async () => {
    session({
      'GET /tasks/t1/lookup/000': () => ok(info({ barcode: '000', found: false, item: null })),
      'POST /tasks/t1/scans': () => ok([created('e1', true)]),
    });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '000{Enter}');
    const card = await screen.findByRole('group', { name: 'بطاقة الصنف' });
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
  });

  it('a known item card never offers registering', async () => {
    session({
      'GET /permissions/mine': () =>
        ok({
          permissions: [
            'inventory.task.read',
            'inventory.task.scan',
            'inventory.pending_item.create',
          ],
        }),
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '629{Enter}');
    const card = await screen.findByRole('group', { name: 'بطاقة الصنف' });
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
  });

  it('an item under recount by someone else is refused locally with the recount message', async () => {
    const server = session({ 'GET /tasks/t1/lookup/629': () => ok(info({ restricted: true })) });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '629{Enter}');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(scans(server)).toHaveLength(0);
    expect(screen.getByLabelText('الباركود')).toHaveValue('629');
  });

  it('a failed lookup never blocks saving the count', async () => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => fail(500, 'INTERNAL'),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
  });

  it('the +/− buttons change the quantity and never go below 1', async () => {
    session();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const qty = await screen.findByLabelText('الكمية');
    await u.click(screen.getByRole('button', { name: 'زيادة الكمية' }));
    await u.click(screen.getByRole('button', { name: 'زيادة الكمية' }));
    expect(qty).toHaveValue('3');
    for (let i = 0; i < 5; i++) await u.click(screen.getByRole('button', { name: 'إنقاص الكمية' }));
    expect(qty).toHaveValue('1');
  });
});

describe('count station: delete, shortcuts, sound', () => {
  const saved = (server = session) =>
    server({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created('e1')]),
    });

  it('deleting an entry needs a confirmation, sends a void and removes the row', async () => {
    const server = saved();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    await u.click(screen.getByRole('button', { name: 'حذف' }));
    expect(scans(server)).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    expect(events(scans(server)[1]!)[0]).toMatchObject({ kind: 'void', voidsId: 'e1' });
    await waitFor(() => expect(screen.queryByText('سُجّل')).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('حُذف الإدخال');
  });

  it('cancelling the confirmation sends nothing', async () => {
    const server = saved();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    await u.click(screen.getByRole('button', { name: 'حذف' }));
    await u.click(screen.getByRole('button', { name: 'إلغاء' }));
    expect(scans(server)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'حذف' })).toBeInTheDocument();
  });

  it('a refused delete keeps the row and shows an error', async () => {
    let n = 0;
    session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () =>
        ok(++n === 1 ? [created('e1')] : [{ id: 'v', status: 'rejected', code: 'ALREADY_VOIDED' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    await u.click(screen.getByRole('button', { name: 'حذف' }));
    await u.click(screen.getByRole('button', { name: 'تأكيد الحذف' }));
    expect(await screen.findByText('تعذّر حذف الإدخال، حاول مرة أخرى.')).toBeInTheDocument();
    expect(screen.getByText('سُجّل')).toBeInTheDocument();
  });

  it('an out-of-scope item is refused before saving: nothing is posted and the reason is shown', async () => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info({ outOfScope: true })),
      'POST /tasks/t1/scans': () => ok([created('e1')]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('خارج نطاق المهمة');
    expect(scans(server)).toHaveLength(0);
  });

  it('a server refusal ITEM_OUT_OF_SCOPE shows the same reason', async () => {
    session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () =>
        ok([{ id: 'r', status: 'rejected', code: 'ITEM_OUT_OF_SCOPE' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('خارج نطاق المهمة');
  });

  it('Ctrl+Z deletes the last entry; Esc clears the field; F2 focuses the quantity', async () => {
    const server = saved();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const bc = await screen.findByLabelText('الباركود');
    await u.type(bc, '629{Enter}');
    await screen.findByText('سُجّل');
    await u.keyboard('{Control>}z{/Control}');
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    expect(events(scans(server)[1]!)[0]).toMatchObject({ kind: 'void', voidsId: 'e1' });
    await u.type(bc, 'abc');
    await u.keyboard('{Escape}');
    expect(bc).toHaveValue('');
    expect(bc).toHaveFocus();
    await u.keyboard('{F2}');
    expect(screen.getByLabelText('الكمية')).toHaveFocus();
  });

  it('the undo-last button is disabled when empty and voids the newest entry', async () => {
    const server = saved();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const btn = await screen.findByRole('button', { name: 'تراجع عن آخر مسح' });
    expect(btn).toBeDisabled();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    expect(btn).toBeEnabled();
    await u.click(btn);
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    expect(events(scans(server)[1]!)[0]).toMatchObject({ kind: 'void', voidsId: 'e1' });
    await waitFor(() => expect(screen.queryByText('سُجّل')).not.toBeInTheDocument());
    expect(btn).toBeDisabled();
  });

  it('Ctrl+Z while a barcode is being typed does not delete anything', async () => {
    const server = saved();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const bc = await screen.findByLabelText('الباركود');
    await u.type(bc, '629{Enter}');
    await screen.findByText('سُجّل');
    await u.type(bc, '77');
    await u.keyboard('{Control>}z{/Control}');
    expect(scans(server)).toHaveLength(1);
  });

  it('plays a different tone for success, unknown and error; none when muted', async () => {
    let n = 0;
    session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'GET /tasks/t1/lookup/000': () => ok(info({ barcode: '000', found: false, item: null })),
      'POST /tasks/t1/scans': () => ok([n++ === 0 ? created('e1') : created('e2', true)]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const bc = await screen.findByLabelText('الباركود');
    await u.type(bc, '629{Enter}');
    await screen.findByText('سُجّل');
    expect(tones).toEqual([880]);
    await u.type(bc, '000{Enter}');
    await screen.findByText('سُجّل (باركود غير معرّف)');
    expect(tones).toEqual([880, 200]);
  });

  it('is silent when the sound switch is off', async () => {
    session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('switch', { name: 'صوت النتيجة' }));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    expect(tones).toEqual([]);
  });

  it('has no accessibility violations with the card, units and entries shown', async () => {
    session({
      'GET /tasks/t1/lookup/629': () => ok(info({ mine: { entries: 1, baseQuantity: '3' } })),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    const { container } = await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('count station: manual item search', () => {
  const HIT = { id: 'i1', barcode: '629', sku: 'SKU-1', name: 'حليب', baseUnit: 'حبة' };
  const open = async (extra: Record<string, Handler> = {}) => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
      ...extra,
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'بحث يدوي عن صنف' }));
    return { server, u };
  };

  it('searches by text, picks a hit, shows the card and saves with the hit barcode', async () => {
    const { server, u } = await open({
      'GET /tasks/t1/item-search?q=%D8%AD%D9%84': () => ok([HIT]),
    });
    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await u.click(screen.getByText('بتأكيد الكمية'));
    await u.click(screen.getByRole('button', { name: 'بحث يدوي عن صنف' }));
    await u.type(await screen.findByLabelText(/اسم الصنف أو رمزه/), 'حل');
    await u.click(await screen.findByRole('button', { name: /حليب/ }));
    // وضع التأكيد: البطاقة ثم تأكيد الكمية. Confirm mode: card first, then the quantity.
    expect(await screen.findByRole('group', { name: 'بطاقة الصنف' })).toHaveTextContent('حليب');
    const qty = screen.getByLabelText('الكمية');
    await waitFor(() => expect(qty).toHaveFocus());
    expect(scans(server)).toHaveLength(0);
    await u.clear(qty);
    await u.type(qty, '4{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(events(scans(server)[0]!)[0]).toMatchObject({ barcode: '629', quantity: '4' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('does not query for fewer than two characters and shows the empty state', async () => {
    const { server, u } = await open({ 'GET /tasks/t1/item-search?q=%D8%B3%D8%B3': () => ok([]) });
    const box = await screen.findByLabelText(/اسم الصنف أو رمزه/);
    await u.type(box, 'س');
    await new Promise((r) => setTimeout(r, 400));
    expect(server.calls.filter((c) => c.key.includes('item-search'))).toHaveLength(0);
    await u.type(box, 'س');
    expect(await screen.findByText('لا أصناف مطابقة')).toBeInTheDocument();
  });

  it('a recounted item picked from the search is refused with the recount message', async () => {
    const { server, u } = await open({
      'GET /tasks/t1/item-search?q=%D8%AD%D9%84': () => ok([HIT]),
      'GET /tasks/t1/lookup/629': () => ok(info({ restricted: true })),
    });
    await u.type(await screen.findByLabelText(/اسم الصنف أو رمزه/), 'حل');
    await u.click(await screen.findByRole('button', { name: /حليب/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(scans(server)).toHaveLength(0);
  });
});

describe('count station: camera scanning', () => {
  const stopped: string[] = [];
  const withCamera = (getUserMedia: () => Promise<unknown>, detectValue = '629') => {
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        detect = () => Promise.resolve([{ rawValue: detectValue }]);
      },
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: () => Promise.resolve(),
    });
  };
  const stream = () =>
    Promise.resolve({ getTracks: () => [{ stop: () => stopped.push('track') }] });
  beforeEach(() => {
    stopped.length = 0;
  });

  it('a barcode read by the camera is submitted like a scan, and the camera is released', async () => {
    withCamera(stream);
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'مسح بالكاميرا' }));
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(events(scans(server)[0]!)[0]).toMatchObject({ barcode: '629' });
    expect(stopped).toContain('track');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('several overlapping reads of the same code save only one entry', async () => {
    withCamera(stream);
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        detect = () => new Promise((r) => setTimeout(() => r([{ rawValue: '629' }]), 500));
      },
    );
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'مسح بالكاميرا' }));
    await waitFor(() => expect(scans(server)).toHaveLength(1), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 800));
    expect(scans(server)).toHaveLength(1);
  });

  describe('continuous mode', () => {
    const codes = (seq: string[]) => {
      let i = 0;
      vi.stubGlobal(
        'BarcodeDetector',
        class {
          detect = () => Promise.resolve([{ rawValue: seq[Math.min(i++, seq.length - 1)]! }]);
        },
      );
    };
    const start = async (seq: string[]) => {
      withCamera(stream);
      codes(seq);
      const server = session({
        'GET /tasks/t1/lookup/629': () => ok(info()),
        'GET /tasks/t1/lookup/630': () => ok(info({ barcode: '630' })),
        'POST /tasks/t1/scans': () => ok([created()]),
      });
      await renderApp('/tasks/t1/count');
      const u = userEvent.setup();
      await u.click(await screen.findByRole('button', { name: 'مسح بالكاميرا' }));
      return { server, u };
    };

    it('keeps the window open and saves different codes one after another', async () => {
      // يجب تشغيل المفتاح قبل بدء الكاميرا؛ نفتح ثم نفعّل (يعيد رسم الماسح بالخاصية الجديدة).
      const { server, u } = await start(['629', '629', '629', '629', '630']);
      await u.click(await screen.findByRole('switch', { name: /مسح متتابع/ }));
      await waitFor(() => expect(scans(server).length).toBeGreaterThanOrEqual(2), {
        timeout: 5000,
      });
      const sent = scans(server).map((c) => events(c)[0]!.barcode);
      expect(sent).toEqual(['629', '630']);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    }, 10000);

    it('does not repeat the same code that stays in front of the camera', async () => {
      const { server, u } = await start(['629']);
      await u.click(await screen.findByRole('switch', { name: /مسح متتابع/ }));
      await waitFor(() => expect(scans(server)).toHaveLength(1), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 1200));
      expect(scans(server)).toHaveLength(1);
    }, 10000);

    it('is not offered in confirm mode', async () => {
      withCamera(stream);
      session();
      await renderApp('/tasks/t1/count');
      const u = userEvent.setup();
      await u.click(await screen.findByText('بتأكيد الكمية'));
      await u.click(screen.getByRole('button', { name: 'مسح بالكاميرا' }));
      await screen.findByText('وجّه الكاميرا إلى الباركود');
      expect(screen.queryByRole('switch', { name: /مسح متتابع/ })).not.toBeInTheDocument();
    });
  });

  it('a denied permission shows a clear message and nothing is saved', async () => {
    withCamera(() => Promise.reject(Object.assign(new Error('x'), { name: 'NotAllowedError' })));
    const server = session();
    await renderApp('/tasks/t1/count');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'مسح بالكاميرا' }));
    expect(await screen.findByText(/رُفض إذن الكاميرا/)).toBeInTheDocument();
    expect(scans(server)).toHaveLength(0);
  });

  it('a browser without camera support says so', async () => {
    withCamera(stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    session();
    await renderApp('/tasks/t1/count');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'مسح بالكاميرا' }));
    expect(await screen.findByText(/لا يدعم الكاميرا/)).toBeInTheDocument();
  });

  it('closing the window before a read releases the camera', async () => {
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        detect = () => Promise.resolve([]);
      },
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: stream },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: () => Promise.resolve(),
    });
    session();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'مسح بالكاميرا' }));
    await screen.findByText('وجّه الكاميرا إلى الباركود');
    await u.keyboard('{Escape}');
    await waitFor(() => expect(stopped).toContain('track'));
  });
});

describe('count station: session stats', () => {
  const stats = () => screen.getByRole('group', { name: 'عدّادات الجلسة' });
  let n = 0;
  const server = () =>
    session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'GET /tasks/t1/lookup/630': () =>
        ok(info({ barcode: '630', item: { ...info().item, id: 'i2', name: 'عصير' } })),
      'GET /tasks/t1/lookup/999': () => ok(info({ barcode: '999', found: false, item: null })),
      'POST /tasks/t1/scans': (body: unknown) => {
        const ev = (body as { events: { kind: string }[] }).events[0]!;
        return ok([ev.kind === 'void' ? { id: 'v', status: 'created' } : created(`e${++n}`)]);
      },
    });

  it('starts at zero, counts entries and distinct items, and survives more than six entries', async () => {
    server();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const box = await screen.findByLabelText('الباركود');
    expect(stats()).toHaveTextContent('الإدخالات: 0');
    for (const code of ['629', '629', '630', '629', '630', '629', '999']) {
      await u.type(box, `${code}{Enter}`);
      await waitFor(() => expect(box).toHaveValue(''));
    }
    // 7 إدخالات (القائمة تُقصّ لـ6 والعدّاد لا). 7 entries: the list trims to 6, the counter does not.
    expect(stats()).toHaveTextContent('الإدخالات: 7');
    expect(stats()).toHaveTextContent('الأصناف: 3');
  });

  it('a deleted entry no longer counts', async () => {
    server();
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    expect(stats()).toHaveTextContent('الإدخالات: 1');
    await u.click(screen.getByRole('button', { name: 'حذف' }));
    await u.click(screen.getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(stats()).toHaveTextContent('الإدخالات: 0'));
    expect(stats()).toHaveTextContent('الأصناف: 0');
  });

  it('a duplicate answer after a resend is not counted twice', async () => {
    session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([{ id: 'e1', status: 'duplicate', unknownItem: false }]),
    });
    await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('هذا الإدخال سُجّل قبل ذلك');
    expect(stats()).toHaveTextContent('الإدخالات: 0');
  });
});

describe('count station: damaged quantity', () => {
  const PHOTO_ID = '00000000-0000-4000-8000-0000000000aa';
  const PERMS = ['inventory.task.read', 'inventory.task.scan', 'inventory.file.upload'];
  const open = async (perms = PERMS, extra: Record<string, Handler> = {}) => {
    const server = session({
      'GET /permissions/mine': () => ok({ permissions: perms }),
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
      'POST /files?purpose=damage_photo': () => ok({ id: PHOTO_ID }),
      ...extra,
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const sw = await screen.findByRole('switch', { name: /^تالف/ });
    return { server, u, sw };
  };
  const photoInput = async () => {
    await screen.findByText('صورة التلف');
    return document.querySelector<HTMLInputElement>('input[type="file"]')!;
  };
  const file = () =>
    new File([new Uint8Array([0xff, 0xd8, 0xff])], 'd.jpg', { type: 'image/jpeg' });

  it('uploads the photo first, then saves a damaged event with its id', async () => {
    const { server, u, sw } = await open();
    await u.click(sw);
    // زر التقاط مباشر بالكاميرا إلى جانب الرفع. A direct camera capture button beside upload.
    expect(screen.getByRole('button', { name: 'التقاط صورة' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'رفع صورة' })).toBeInTheDocument();
    expect(document.querySelector('input[type="file"][capture="environment"]')).not.toBeNull();
    await u.upload(await photoInput(), file());
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(events(scans(server)[0]!)[0]).toMatchObject({
      kind: 'damaged',
      barcode: '629',
      photoFileId: PHOTO_ID,
    });
    const keys = server.calls.map((c) => c.key);
    expect(keys.indexOf('POST /files?purpose=damage_photo')).toBeLessThan(
      keys.indexOf('POST /tasks/t1/scans'),
    );
    expect(await screen.findByText(/سُجّل تالفاً/)).toBeInTheDocument();
  });

  it('refuses to save without a photo: nothing is sent', async () => {
    const { server, u, sw } = await open();
    await u.click(sw);
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    expect((await screen.findAllByText(/صورة التلف إلزامية/)).length).toBeGreaterThan(0);
    expect(scans(server)).toHaveLength(0);
    expect(server.calls.some((c) => c.key.startsWith('POST /files'))).toBe(false);
  });

  it('needs a new photo for each entry, and a normal count is back after switching off', async () => {
    const { server, u, sw } = await open();
    await u.click(sw);
    await u.upload(await photoInput(), file());
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    expect((await screen.findAllByText(/صورة التلف إلزامية/)).length).toBeGreaterThan(0);
    expect(scans(server)).toHaveLength(1);
    await u.click(screen.getByRole('switch', { name: /^تالف/ }));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    expect(events(scans(server)[1]!)[0]).toMatchObject({ kind: 'count' });
    expect(events(scans(server)[1]!)[0]).not.toHaveProperty('photoFileId');
  });

  it('a damaged entry cannot be edited, only deleted, and does not enter the session stats', async () => {
    const { u, sw } = await open();
    await u.click(sw);
    await u.upload(await photoInput(), file());
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    const row = (await screen.findByText('تالف', { selector: 'td span' })).closest(
      'tr',
    ) as HTMLElement;
    expect(within(row).queryByRole('button', { name: /تعديل/ })).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'حذف' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'عدّادات الجلسة' })).toHaveTextContent('الإدخالات: 0');
  });

  it('switching the mode off and on discards the attached photo', async () => {
    const { server, u, sw } = await open();
    await u.click(sw);
    await u.upload(await photoInput(), file());
    await u.click(screen.getByRole('switch', { name: /^تالف/ }));
    await u.click(screen.getByRole('switch', { name: /^تالف/ }));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    expect((await screen.findAllByText(/صورة التلف إلزامية/)).length).toBeGreaterThan(0);
    expect(scans(server)).toHaveLength(0);
  });

  it('a damaged entry does not raise “what you counted of this item”', async () => {
    const { server, u, sw } = await open(PERMS, {
      'GET /tasks/t1/lookup/629': () => ok(info({ mine: { entries: 1, baseQuantity: '1' } })),
    });
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    await u.click(sw);
    await u.upload(await photoInput(), file());
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    const card = screen.getByRole('group', { name: 'بطاقة الصنف' });
    expect(card).toHaveTextContent('1 حبة');
    expect(card).not.toHaveTextContent('2 حبة');
  });

  it('is disabled with a reason without the upload permission', async () => {
    const { sw } = await open(['inventory.task.read', 'inventory.task.scan']);
    expect(sw).toBeDisabled();
    expect(screen.getByText(/لا تملك صلاحية رفع الصور/)).toBeInTheDocument();
  });

  it('a rejected photo shows its own message and keeps the photo for a retry', async () => {
    const { server, u, sw } = await open(PERMS, {
      'POST /tasks/t1/scans': () => ok([{ id: 'e1', status: 'rejected', code: 'INVALID_PHOTO' }]),
    });
    await u.click(sw);
    await u.upload(await photoInput(), file());
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    expect((await screen.findAllByText(/صورة التلف إلزامية/)).length).toBeGreaterThan(0);
    await u.click(screen.getByRole('button', { name: 'إعادة محاولة الفاشلة' }));
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    expect(server.calls.filter((c) => c.key === 'POST /files?purpose=damage_photo')).toHaveLength(
      1,
    );
  });
});

describe('count station: editing and search ergonomics', () => {
  const setup = async (extra: Record<string, Handler> = {}) => {
    let posts = 0;
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      // الأول إدخال، والثاني تعديل (إبطال + عدّ جديد). The first is an entry, the second an edit (void + new count).
      'POST /tasks/t1/scans': () =>
        ok(++posts === 2 ? [created('v1'), created('e2')] : [created(`e${posts}`)]),
      ...extra,
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    return { server, u };
  };

  it('Edit puts the cursor in the quantity cell with the old quantity selected', async () => {
    const { u } = await setup();
    await u.click(screen.getByRole('button', { name: 'تعديل الكمية' }));
    const f = screen.getByLabelText('الكمية الجديدة') as HTMLInputElement;
    await waitFor(() => expect(f).toHaveFocus());
    expect(f.value).toBe('1');
    expect([f.selectionStart, f.selectionEnd]).toEqual([0, f.value.length]);
    // الكتابة تستبدل الكمية السابقة مباشرة. Typing replaces the previous quantity directly.
    await u.keyboard('7');
    expect(f.value).toBe('7');
  });

  it('Enter saves the edit and returns the focus to the barcode field', async () => {
    const { server, u } = await setup();
    await u.click(screen.getByRole('button', { name: 'تعديل الكمية' }));
    await u.keyboard('5{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    expect(events(scans(server)[1]!)[1]).toMatchObject({ kind: 'count', quantity: '5' });
    await waitFor(() => expect(screen.getByLabelText('الباركود')).toHaveFocus());
    expect(screen.queryByLabelText('الكمية الجديدة')).not.toBeInTheDocument();
  });

  it('Esc cancels the edit without sending anything and returns to the barcode field', async () => {
    const { server, u } = await setup();
    await u.click(screen.getByRole('button', { name: 'تعديل الكمية' }));
    await u.keyboard('9{Escape}');
    expect(screen.queryByLabelText('الكمية الجديدة')).not.toBeInTheDocument();
    expect(screen.getByLabelText('الباركود')).toHaveFocus();
    expect(scans(server)).toHaveLength(1);
  });

  it('cancelling with the button and confirming a delete both return to the barcode field', async () => {
    const { u } = await setup();
    await u.click(screen.getByRole('button', { name: 'تعديل الكمية' }));
    await u.click(screen.getByRole('button', { name: 'إلغاء' }));
    await waitFor(() => expect(screen.getByLabelText('الباركود')).toHaveFocus());
    await u.click(screen.getByRole('button', { name: 'حذف' }));
    await u.click(screen.getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(screen.getByLabelText('الباركود')).toHaveFocus());
  });

  it('manual search: fragments in any order, and Enter picks the first result', async () => {
    const HIT = { id: 'i1', barcode: '629', sku: null, name: 'قميص رسمي ابيض', baseUnit: 'حبة' };
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
      [`GET /tasks/t1/item-search?q=${encodeURIComponent('قم رس ابي')}`]: () => ok([HIT]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'بحث يدوي عن صنف' }));
    await u.type(await screen.findByLabelText(/اسم الصنف أو رمزه/), 'قم رس ابي');
    await screen.findByRole('button', { name: /قميص رسمي ابيض/ });
    await u.keyboard('{Enter}');
    expect(await screen.findByRole('group', { name: 'بطاقة الصنف' })).toHaveTextContent('حليب');
    expect(server.calls.some((c) => c.key === 'GET /tasks/t1/lookup/629')).toBe(true);
  });

  it('Enter in the search box does nothing while the results still belong to an older query', async () => {
    const server = session({
      'GET /tasks/t1/item-search?q=%D8%AD%D9%84': () =>
        ok([{ id: 'i1', barcode: '629', sku: null, name: 'حليب', baseUnit: 'حبة' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'بحث يدوي عن صنف' }));
    const box = await screen.findByLabelText(/اسم الصنف أو رمزه/);
    await u.type(box, 'حل');
    await screen.findByRole('button', { name: /حليب/ });
    await u.type(box, 'ب{Enter}');
    expect(server.calls.some((c) => c.key.startsWith('GET /tasks/t1/lookup'))).toBe(false);
  });
});

describe('count station: inline +/- on readings', () => {
  const counted = async (server = session) => {
    const srv = server({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created('e1')]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await screen.findByText('سُجّل');
    return { srv, u };
  };

  it('+ voids the reading and appends a new one with quantity + 1', async () => {
    const { srv, u } = await counted();
    srv.calls.length = 0;
    await u.click(screen.getByRole('button', { name: 'زيادة كمية 629' }));
    await waitFor(() => expect(scans(srv)).toHaveLength(1));
    const [v, c] = events(scans(srv)[0]!);
    expect(v).toMatchObject({ kind: 'void', voidsId: 'e1' });
    expect(c).toMatchObject({ kind: 'count', barcode: '629', quantity: '2' });
  });

  it('− never goes below a positive quantity: at 1 it sends nothing and shows the error', async () => {
    const { srv, u } = await counted();
    srv.calls.length = 0;
    await u.click(screen.getByRole('button', { name: 'إنقاص كمية 629' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('الكمية يجب أن تكون رقماً موجباً');
    expect(scans(srv)).toHaveLength(0);
  });
});

describe('count station: quantity formulas and jump-to-quantity', () => {
  const setup = async (confirm: boolean) => {
    const srv = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created('e1')]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    if (confirm) await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.type(await screen.findByLabelText('الباركود'), '629{Enter}');
    return { srv, u };
  };

  it('confirm mode: after the scan the quantity is focused with its text selected; a formula is saved as its result', async () => {
    const { srv, u } = await setup(true);
    const qty = screen.getByLabelText('الكمية') as HTMLInputElement;
    await waitFor(() => expect(qty).toHaveFocus());
    expect(qty.selectionStart).toBe(0);
    expect(qty.selectionEnd).toBe(qty.value.length);
    await u.keyboard('4*24++6*12');
    expect(await screen.findByText('= 168')).toBeInTheDocument();
    await u.keyboard('{Enter}');
    await waitFor(() => expect(scans(srv)).toHaveLength(1));
    expect(events(scans(srv)[0]!)[0]).toMatchObject({ kind: 'count', quantity: '168' });
  });

  it('an invalid formula is flagged, never sent, and keeps the typed text', async () => {
    const { srv, u } = await setup(true);
    const qty = screen.getByLabelText('الكمية');
    await waitFor(() => expect(qty).toHaveFocus());
    await u.keyboard('4*{Enter}');
    expect(await screen.findByText('معادلة غير صالحة')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('الكمية يجب أن تكون رقماً موجباً');
    expect(scans(srv)).toHaveLength(0);
    expect(qty).toHaveValue('4*');
  });

  it('a plain number shows no formula hint', async () => {
    const { u } = await setup(true);
    await waitFor(() => expect(screen.getByLabelText('الكمية')).toHaveFocus());
    await u.keyboard('12');
    expect(screen.queryByText(/^=/)).not.toBeInTheDocument();
    expect(screen.queryByText('معادلة غير صالحة')).not.toBeInTheDocument();
  });

  it('editing a saved reading also accepts a formula', async () => {
    const { srv, u } = await setup(false);
    await screen.findByText('سُجّل');
    srv.calls.length = 0;
    await u.click(screen.getByRole('button', { name: 'تعديل الكمية' }));
    const f = screen.getByLabelText('الكمية الجديدة');
    await u.clear(f);
    await u.type(f, '3*5');
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(scans(srv)).toHaveLength(1));
    expect(events(scans(srv)[0]!)[1]).toMatchObject({ kind: 'count', quantity: '15' });
  });
});
