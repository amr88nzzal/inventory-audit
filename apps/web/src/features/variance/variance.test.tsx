import { screen, waitFor, within } from '@testing-library/react';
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
  balancesCount: 3,
  exportState: null,
  balancesUploadedAt: null,
  assignees: [],
  version: 3,
  createdAt: '2026-01-01T00:00:00Z',
};
const RES = 'GET /tasks/t1/results?page=1&pageSize=25&filter=all&sort=difference&tolerancePct=0';
const APPR = 'GET /tasks/t1/variance-approvals';
const results = () => ({
  body: {
    data: [],
    meta: {
      page: 1,
      pageSize: 25,
      total: 0,
      totalPages: 1,
      frozen: false,
      summary: {
        items: 2,
        matched: 0,
        over: 0,
        short: 2,
        flagged: 0,
        totalCounted: '1',
        totalTheoretical: '10',
        totalDifference: '-9',
        unknownBarcodes: 0,
        unknownQuantity: '0',
        damagedQuantity: '0',
        recountPending: 0,
      },
    },
  },
});
const ITEM = '00000000-0000-7000-8000-000000000001';
const R1 = '00000000-0000-7000-8000-0000000000a1';
const R2 = '00000000-0000-7000-8000-0000000000a2';
const item = (over: Record<string, unknown> = {}) => ({
  itemId: ITEM,
  barcode: '6290001',
  name: 'حليب',
  baseUnit: 'قطعة',
  difference: '-4',
  unitPrice: '10',
  value: '40',
  approved: false,
  reasonId: null,
  reasonName: null,
  note: null,
  approvedBy: null,
  approvedAt: null,
  ...over,
});
const SUP = ['inventory.task.read', 'inventory.task.read_all', 'inventory.task.close'];
const APPROVER = [...SUP, 'inventory.task.approve_variance'];
const results_session = (
  permissions: string[],
  approvals: unknown,
  extra: Record<string, Handler> = {},
  task = TASK,
) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    'GET /tasks/t1': () => ok(task),
    [RES]: results,
    [APPR]: () => ok(approvals),
    ...extra,
  });

describe('variance approval panel', () => {
  it('lists the large variances with the threshold hint and a disabled-by-block close', async () => {
    results_session(APPROVER, { threshold: '20.0000', items: [item()] });
    await renderApp('/tasks/t1/results');
    expect(await screen.findByRole('heading', { name: 'الفروقات الكبيرة' })).toBeInTheDocument();
    expect(screen.getByText('1 بانتظار الاعتماد')).toBeInTheDocument();
    expect(screen.getByText(/تتجاوز الحد 20.0000/)).toBeInTheDocument();
    expect(screen.getByText('بانتظار الاعتماد')).toBeInTheDocument();
    // الإغلاق ممنوع في النافذة حتى الاعتماد. Closing is blocked in the dialog until approved.
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: 'إغلاق المهمة' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/1 فرق كبير غير معتمد/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'إغلاق المهمة' })).toBeDisabled();
  });

  it('is hidden when nothing needs approval or approval is off', async () => {
    results_session(APPROVER, { threshold: null, items: [] });
    await renderApp('/tasks/t1/results');
    await screen.findByText(/نتائج حيّة/);
    expect(screen.queryByRole('heading', { name: 'الفروقات الكبيرة' })).not.toBeInTheDocument();
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: 'إغلاق المهمة' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'إغلاق المهمة' })).toBeEnabled();
  });

  it('approves with a reason and a note, then refreshes', async () => {
    let approved = false;
    const server = results_session(APPROVER, null, {
      [APPR]: () =>
        ok({
          threshold: '20.0000',
          items: [
            approved ? item({ approved: true, reasonName: 'تلف', approvedBy: 'سامر' }) : item(),
          ],
        }),
      'GET /variance/reasons?active=true': () =>
        ok([
          { id: R1, name: 'تلف' },
          { id: R2, name: 'خطأ عدّ' },
        ]),
      'POST /tasks/t1/variance-approvals': () => {
        approved = true;
        return ok(item({ approved: true }));
      },
    });
    await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'اعتماد 6290001' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      await axe(dialog, { rules: { 'landmark-no-duplicate-banner': { enabled: false } } }),
    ).toHaveNoViolations();
    // بلا سبب: رسالة ولا طلب. No reason: a message and no request.
    await u.click(within(dialog).getByRole('button', { name: 'اعتماد' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('اختر سبباً');
    expect(server.calls.some((c) => c.key === 'POST /tasks/t1/variance-approvals')).toBe(false);

    await u.click(within(dialog).getByRole('combobox', { name: /السبب/ }));
    await u.click(
      (await screen.findAllByRole('option', { name: 'تلف', hidden: true }))[0] as HTMLElement,
    );
    await u.type(within(dialog).getByLabelText('ملاحظة (اختياري)'), '  عُدّ مرتين ');
    await u.click(within(dialog).getByRole('button', { name: 'اعتماد' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const call = server.calls.find((c) => c.key === 'POST /tasks/t1/variance-approvals');
    expect(call?.body).toEqual({ itemId: ITEM, reasonId: R1, note: 'عُدّ مرتين' });
    expect(await screen.findByText('كلها معتمدة')).toBeInTheDocument();
    expect(screen.getByText('تلف — سامر')).toBeInTheDocument();
    // بعد الاعتماد يُفتح الإغلاق. After approval closing opens up.
    await u.click(screen.getByRole('button', { name: 'إغلاق المهمة' }));
    expect(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'إغلاق المهمة' }),
    ).toBeEnabled();
  });

  it('shows the server error when the approval is refused', async () => {
    results_session(
      APPROVER,
      { threshold: '20.0000', items: [item()] },
      {
        'GET /variance/reasons?active=true': () => ok([{ id: R1, name: 'تلف' }]),
        'POST /tasks/t1/variance-approvals': () => fail(400, 'INVALID_REASON'),
      },
    );
    await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'اعتماد 6290001' }));
    const dialog = await screen.findByRole('dialog');
    await u.click(within(dialog).getByRole('combobox', { name: /السبب/ }));
    await u.click(
      (await screen.findAllByRole('option', { name: 'تلف', hidden: true }))[0] as HTMLElement,
    );
    await u.click(within(dialog).getByRole('button', { name: 'اعتماد' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('السبب غير موجود أو معطَّل.');
  });

  it('without the approve permission there is no approve button and a hint says so', async () => {
    results_session(SUP, { threshold: '20.0000', items: [item()] });
    await renderApp('/tasks/t1/results');
    await screen.findByRole('heading', { name: 'الفروقات الكبيرة' });
    expect(screen.queryByRole('button', { name: /^اعتماد/ })).not.toBeInTheDocument();
    expect(screen.getByText(/يلزم مشرف يملك صلاحية الاعتماد/)).toBeInTheDocument();
  });

  it('after close it shows the approvals read-only', async () => {
    results_session(
      APPROVER,
      {
        threshold: '20.0000',
        items: [item({ approved: true, reasonName: 'تلف', approvedBy: 'سامر' })],
      },
      {},
      { ...TASK, status: 'closed' },
    );
    await renderApp('/tasks/t1/results');
    expect(await screen.findByText('تلف — سامر')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /اعتماد 6290001|إعادة الاعتماد/ }),
    ).not.toBeInTheDocument();
  });

  it('the close dialog explains a server-side refusal', async () => {
    results_session(
      SUP,
      { threshold: null, items: [] },
      { 'POST /tasks/t1/close': () => fail(409, 'VARIANCE_APPROVAL_REQUIRED') },
    );
    await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'إغلاق المهمة' }));
    const dialog = await screen.findByRole('dialog');
    await u.click(within(dialog).getByRole('button', { name: 'إغلاق المهمة' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'توجد فروقات كبيرة غير معتمدة تمنع الإغلاق.',
    );
  });
});

const CFG = ['inventory.variance.configure'];
const settings_session = (
  extra: Record<string, Handler> = {},
  threshold: string | null = '250.5000',
) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions: CFG }),
    'GET /variance/settings': () => ok({ threshold, version: 1 }),
    'GET /variance/reasons': () =>
      ok([
        { id: 'r1', name: 'تلف', active: true, version: 1 },
        { id: 'r2', name: 'خطأ عدّ', active: false, version: 2 },
      ]),
    ...extra,
  });

describe('variance settings page', () => {
  it('shows the threshold and the reasons, in the menu only with configure; no a11y violations', async () => {
    settings_session();
    const { container } = await renderApp('/variance-settings');
    expect(await screen.findByDisplayValue('250.5')).toBeInTheDocument();
    expect(screen.getByText('الاعتماد مفعّل')).toBeInTheDocument();
    expect(await screen.findByText('خطأ عدّ')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'اعتماد الفروقات' })).toBeInTheDocument();
    expect(
      await axe(container, { rules: { 'landmark-no-duplicate-banner': { enabled: false } } }),
    ).toHaveNoViolations();
  });

  it('saves a threshold, clears it to null, and rejects bad values locally', async () => {
    const server = settings_session({
      'PUT /variance/settings': () => ok({ threshold: null, version: 2 }),
    });
    await renderApp('/variance-settings');
    const u = userEvent.setup();
    const box = await screen.findByLabelText('الحد');
    await u.clear(box);
    await u.type(box, 'abc');
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('مبلغ موجب');
    expect(server.calls.some((c) => c.key === 'PUT /variance/settings')).toBe(false);

    await u.clear(box);
    await u.type(box, ' 300 ');
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    expect(await screen.findByText('تم الحفظ.')).toBeInTheDocument();
    await u.clear(box);
    await u.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() =>
      expect(
        server.calls.filter((c) => c.key === 'PUT /variance/settings').map((c) => c.body),
      ).toEqual([{ threshold: '300' }, { threshold: null }]),
    );
  });

  it('adds, renames, toggles and deletes a reason (with confirmation) and shows conflicts', async () => {
    const server = settings_session({
      'POST /variance/reasons': () => ok({ id: 'r3' }),
      'PATCH /variance/reasons/r1': (b) =>
        (b as { name?: string }).name === 'مكرر' ? fail(409, 'REASON_NAME_TAKEN') : ok({}),
      'PATCH /variance/reasons/r2': () => ok({}),
      'DELETE /variance/reasons/r1': () => ok({ deleted: true }),
    });
    await renderApp('/variance-settings');
    const u = userEvent.setup();
    await screen.findByText('تلف');

    await u.click(screen.getByRole('button', { name: 'سبب جديد' }));
    let dialog = await screen.findByRole('dialog');
    await u.type(within(dialog).getByLabelText('السبب'), '  سرقة ');
    await u.click(within(dialog).getByRole('button', { name: 'حفظ' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === 'POST /variance/reasons')?.body).toEqual({
        name: 'سرقة',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await u.click(screen.getByRole('button', { name: 'تعديل تلف' }));
    dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText('السبب');
    await u.clear(field);
    await u.type(field, 'مكرر');
    await u.click(within(dialog).getByRole('button', { name: 'حفظ' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('يوجد سبب بهذا الاسم.');
    await u.click(within(dialog).getByRole('button', { name: 'إلغاء' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await u.click(screen.getByRole('switch', { name: 'فعّال: خطأ عدّ' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === 'PATCH /variance/reasons/r2')?.body).toEqual({
        version: 2,
        active: true,
      }),
    );

    await u.click(screen.getByRole('button', { name: 'حذف تلف' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/ستبقى|تبقى الاعتمادات القديمة/)).toBeInTheDocument();
    expect(server.calls.some((c) => c.key === 'DELETE /variance/reasons/r1')).toBe(false);
    await u.click(within(dialog).getByRole('button', { name: 'حذف' }));
    await waitFor(() =>
      expect(server.calls.some((c) => c.key === 'DELETE /variance/reasons/r1')).toBe(true),
    );
  });

  it('the menu hides the page without the configure permission', async () => {
    fakeServer({
      'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
      'GET /auth/me': () => ok(user()),
      'GET /permissions/mine': () => ok({ permissions: ['inventory.task.read'] }),
    });
    await renderApp('/');
    await screen.findByRole('link', { name: 'مهام الجرد' });
    expect(screen.queryByRole('link', { name: 'اعتماد الفروقات' })).not.toBeInTheDocument();
  });
});
