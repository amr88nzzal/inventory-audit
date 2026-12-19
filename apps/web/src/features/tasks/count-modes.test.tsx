import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeServer, ok, renderApp, user } from '../../test/helpers';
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
const U_BOX = '00000000-0000-7000-8000-0000000000b1';
const info = (over: Record<string, unknown> = {}) => ({
  barcode: '629',
  found: true,
  item: {
    id: 'i1',
    name: 'حليب',
    sku: 'SKU-1',
    baseUnit: 'حبة',
    units: [{ id: U_BOX, name: 'صندوق', factor: '24', barcode: '629-BOX' }],
  },
  mine: { entries: 0, baseQuantity: '0' },
  restricted: false,
  ...over,
});
const created = (id = 'e1', unknownItem = false) => ({ id, status: 'created', unknownItem });
const session = (extra: Record<string, Handler> = {}, task: Record<string, unknown> = TASK) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () =>
      ok({
        permissions: ['inventory.task.read', 'inventory.task.scan', 'inventory.file.upload'],
      }),
    'GET /tasks/t1': () => ok(task),
    ...extra,
  });
const scans = (server: ReturnType<typeof session>) =>
  server.calls.filter((c) => c.key === 'POST /tasks/t1/scans');
const events = (c: { body: unknown }) => (c.body as { events: Record<string, unknown>[] }).events;

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('count station: +1 mode', () => {
  it('locks the quantity at 1, disables damaged, and each scan (incl. a pack barcode) adds one unit', async () => {
    let mine = 0;
    const server = session({
      'GET /tasks/t1/lookup/629': () =>
        ok(info({ mine: { entries: mine, baseQuantity: String(mine) } })),
      'GET /tasks/t1/lookup/629-BOX': () =>
        ok(
          info({
            barcode: '629-BOX',
            mine: { entries: mine, baseQuantity: String(mine) },
            matchedUnit: { id: U_BOX, name: 'صندوق', factor: '24', barcode: '629-BOX' },
          }),
        ),
      'POST /tasks/t1/scans': () => {
        mine += 1;
        return ok([created(`e${mine}`)]);
      },
    });
    const first = await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    // التالف يعمل قبل +1، وبدء +1 يطفئه ويعطّله. Damaged works before +1; starting +1 turns it off and disables it.
    const damaged = await screen.findByRole('switch', { name: /^تالف/ });
    await u.click(damaged);
    expect(damaged).toBeChecked();
    await u.click(screen.getByText('+1'));
    expect(localStorage.getItem('inventory.count.mode')).toBe('plusOne');
    expect(screen.getByRole('switch', { name: /^تالف/ })).toBeDisabled();
    expect(screen.getByRole('switch', { name: /^تالف/ })).not.toBeChecked();
    const qty = screen.getByLabelText('الكمية');
    expect(qty).toHaveValue('1');
    expect(qty).toBeDisabled();
    expect(screen.getByText(/مقفلة في وضع \+1/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'زيادة الكمية' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'إنقاص الكمية' })).toBeDisabled();

    const field = screen.getByLabelText('الباركود');
    // مسحتان متماثلتان مقصودتان = حدثان، بلا نغمة تحذير تكرار. Two intended identical scans = two events, with no repeat-warning tone.
    await u.type(field, '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    await u.type(field, '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    expect(events(scans(server)[0]!)[0]).toMatchObject({ barcode: '629', quantity: '1' });
    expect(events(scans(server)[1]!)[0]).toMatchObject({ barcode: '629', quantity: '1' });
    expect(await screen.findByText('عددتَ منه: 2 حبة')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveAttribute('data-tone', 'success');

    // باركود صندوق ×24 يضيف صندوقاً واحداً بوحدة التعبئة. A ×24 box barcode adds one box in the pack unit.
    await u.type(field, '629-BOX{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(3));
    expect(events(scans(server)[2]!)[0]).toMatchObject({
      barcode: '629-BOX',
      quantity: '1',
      unitId: U_BOX,
    });
    expect(await screen.findByText('صندوق ×24')).toBeInTheDocument();
    expect(await screen.findByText('عددتَ منه: 26 حبة')).toBeInTheDocument();

    // الوضع يُحفظ في المتصفح. The mode is remembered in the browser.
    first.unmount();
    session();
    await renderApp('/tasks/t1/count');
    expect(await screen.findByRole('radio', { name: '+1' })).toBeChecked();
    expect(screen.getByLabelText('الكمية')).toBeDisabled();
  });

  it('manual search in +1 adds 1 at once, with no quantity confirmation', async () => {
    const server = session({
      'GET /tasks/t1/item-search?q=%D8%AD%D9%84': () =>
        ok([{ id: 'i1', barcode: '629', sku: 'SKU-1', name: 'حليب', baseUnit: 'حبة' }]),
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('+1'));
    await u.click(screen.getByRole('button', { name: 'بحث يدوي عن صنف' }));
    await u.type(await screen.findByLabelText(/اسم الصنف أو رمزه/), 'حل');
    await u.click(await screen.findByRole('button', { name: /حليب/ }));
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(events(scans(server)[0]!)[0]).toMatchObject({ barcode: '629', quantity: '1' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByLabelText('الباركود')).toHaveFocus());
  });
});

describe('count station: serial submit queue', () => {
  it('a second scan during a slow POST is saved after the first, in order, and typed text is kept', async () => {
    let release: (() => void) | null = null;
    let posts = 0;
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'GET /tasks/t1/lookup/630': () =>
        ok(info({ barcode: '630', item: { ...info().item, id: 'i2', name: 'سكر' } })),
      'POST /tasks/t1/scans': () => {
        posts += 1;
        if (posts === 1)
          return new Promise((resolve) => {
            release = () => resolve(ok([created('e1')]));
          });
        return ok([created('e2')]);
      },
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const qty = await screen.findByLabelText('الكمية');
    await u.clear(qty);
    await u.type(qty, '3');
    const field = screen.getByLabelText('الباركود');
    await u.type(field, '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    // الحقل أُفرغ فوراً فتستقبل المسحة الثانية أثناء الانتظار. The field cleared at once, so the second scan lands while waiting.
    expect(field).toHaveValue('');
    await u.type(field, '630{Enter}');
    // ازدواج Enter على حقل فارغ أثناء الانشغال لا يضيف إرسالاً. A doubled Enter on the empty field while busy adds no submit.
    await u.keyboard('{Enter}');
    // نص يُكتب أثناء الانتظار دون Enter. Text typed while waiting, without Enter.
    await u.type(field, '99');
    expect(scans(server)).toHaveLength(1);
    release!();
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    // بترتيبهما، وكل لقطة بالكمية الظاهرة لحظة مسحها. In order, each snapshot with the quantity shown when it was scanned.
    expect(events(scans(server)[0]!)[0]).toMatchObject({ barcode: '629', quantity: '3' });
    expect(events(scans(server)[1]!)[0]).toMatchObject({ barcode: '630', quantity: '3' });
    // ما كُتب أثناء الانتظار لم يُمسح، والتركيز في حقل المسح. What was typed while waiting was not wiped, and focus is in the scan field.
    await waitFor(() => expect(screen.getAllByText('سكر').length).toBeGreaterThan(0));
    expect(field).toHaveValue('99');
    expect(field).toHaveFocus();
    expect(scans(server)).toHaveLength(2);
  });
});

describe('count station: repeat warning', () => {
  it('quick mode: rescanning a counted item saves it and warns with the previous and new totals', async () => {
    let mine = 0;
    const server = session({
      'GET /tasks/t1/lookup/629': () =>
        ok(info({ mine: { entries: mine, baseQuantity: String(mine * 5) } })),
      'POST /tasks/t1/scans': () => {
        mine += 1;
        return ok([created(`e${mine}`)]);
      },
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(screen.getByRole('status')).toHaveAttribute('data-tone', 'success');
    const qty = screen.getByLabelText('الكمية');
    await u.clear(qty);
    await u.type(qty, '2');
    await u.type(field, '629{Enter}');
    // لا منع: حُفظت الإضافة، والبطاقة تحذيرية تذكر السابق والمجموع. No block: the addition saved, and the card warns with the previous and total.
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-tone', 'warning'));
    expect(screen.getByRole('status')).toHaveTextContent('عددتَ هذا الصنف سابقاً (5 حبة)');
    expect(screen.getByRole('status')).toHaveTextContent('أُضيف 2 حبة');
    expect(screen.getByRole('status')).toHaveTextContent('مجموعك 7 حبة');
  });

  it('confirm mode: the card warns before saving, then the result card warns too', async () => {
    const server = session({
      'GET /tasks/t1/lookup/629': () => ok(info({ mine: { entries: 2, baseQuantity: '5' } })),
      'POST /tasks/t1/scans': () => ok([created()]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    await u.click(await screen.findByText('بتأكيد الكمية'));
    await u.type(screen.getByLabelText('الباركود'), '629{Enter}');
    const card = await screen.findByRole('group', { name: 'بطاقة الصنف' });
    expect(within(card).getByText(/عددتَ هذا الصنف سابقاً: 5 حبة/)).toBeInTheDocument();
    expect(scans(server)).toHaveLength(0);
    await u.type(screen.getByLabelText('الكمية'), '{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-tone', 'warning'));
    expect(screen.getByRole('status')).toHaveTextContent('مجموعك 6 حبة');
  });

  it('an unknown barcode scanned again in the session warns from the local log', async () => {
    const server = session({
      'GET /tasks/t1/lookup/999': () => ok(info({ barcode: '999', found: false, item: null })),
      'POST /tasks/t1/scans': () => ok([created('e1', true)]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '999{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(screen.getByRole('status')).toHaveAttribute('data-tone', 'error');
    await u.type(field, '999{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('status')).toHaveAttribute('data-tone', 'warning'));
    expect(screen.getByRole('status')).toHaveTextContent('مسحتَ هذا الباركود غير المعرّف سابقاً');
  });
});

describe('count station: focus after every read', () => {
  it('a refused scan returns focus to the barcode field and keeps the code', async () => {
    session({ 'GET /tasks/t1/lookup/629': () => ok(info({ restricted: true })) });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '629{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('إعادة عدّ لمراجع آخر');
    expect(field).toHaveValue('629');
    expect(field).toHaveFocus();
  });

  it('a server rejection returns focus to the barcode field', async () => {
    session({
      'GET /tasks/t1/lookup/629': () => ok(info()),
      'POST /tasks/t1/scans': () =>
        ok([{ id: 'r', status: 'rejected', code: 'ITEM_OUT_OF_SCOPE' }]),
    });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const field = await screen.findByLabelText('الباركود');
    await u.type(field, '629{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('خارج نطاق المهمة');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(screen.getByText(/فاشلة: 1/)).toBeInTheDocument();
  });

  it('a quantity error focuses the quantity with its text selected, and keeps the barcode', async () => {
    const server = session({ 'GET /tasks/t1/lookup/629': () => ok(info()) });
    await renderApp('/tasks/t1/count');
    const u = userEvent.setup();
    const qty = await screen.findByLabelText('الكمية');
    await u.clear(qty);
    await u.type(qty, 'abc');
    const field = screen.getByLabelText('الباركود');
    await u.type(field, '629{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('الكمية يجب أن تكون رقماً موجباً');
    expect(scans(server)).toHaveLength(0);
    expect(field).toHaveValue('629');
    expect(qty).toHaveFocus();
    expect((qty as HTMLInputElement).selectionStart).toBe(0);
    expect((qty as HTMLInputElement).selectionEnd).toBe(3);
  });
});

describe('count station: blind task', () => {
  it('shows no balance or difference text on the count screen', async () => {
    const server = session(
      {
        'GET /tasks/t1/lookup/629': () => ok(info()),
        'POST /tasks/t1/scans': () => ok([created()]),
      },
      {
        ...TASK,
        blindCount: true,
        balancesCount: null,
        exportState: null,
        balancesUploadedAt: null,
        tolerancePct: null,
        closingNote: null,
      },
    );
    const { container } = await renderApp('/tasks/t1/count');
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '629{Enter}');
    await waitFor(() => expect(scans(server)).toHaveLength(1));
    expect(await screen.findByText('عددتَ منه: 1 حبة')).toBeInTheDocument();
    expect(container.textContent ?? '').not.toMatch(/رصيد|فرق|نظري|NaN|null/);
  });
});
