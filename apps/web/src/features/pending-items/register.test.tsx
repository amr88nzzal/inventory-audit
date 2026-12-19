import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

afterEach(() => vi.unstubAllGlobals());

const TASK_ID = '00000000-0000-7000-8000-000000000071';
const TASK = {
  id: TASK_ID,
  taskNo: 7,
  title: 'جرد',
  warehouseId: 'w',
  warehouseName: 'الرئيسي',
  status: 'in_progress',
  startsAt: null,
  blindCount: false,
  aggregateLocations: true,
  tolerancePct: null,
  scopeCategories: null,
  scopeSuppliers: null,
  scopeLocationIds: [],
  scopeItemIds: [],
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
const FULL = [
  'inventory.task.read',
  'inventory.task.scan',
  'inventory.pending_item.create',
  'inventory.file.upload',
];
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    [`GET /tasks/${TASK_ID}`]: () => ok(TASK),
    [`POST /tasks/${TASK_ID}/scans`]: () =>
      ok([{ id: 'e1', status: 'created', unknownItem: true }]),
    ...extra,
  });
const png = (name: string) =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type: 'image/png' });
// حقل الملف مخفي خلف زر Mantine. The file input is hidden behind Mantine's button.
const fileInput = (d: HTMLElement, i: number) =>
  d.querySelectorAll<HTMLInputElement>('input[type="file"]')[i]!;
// يمسح باركوداً مجهولاً ويفتح نافذة التسجيل. Scans an unknown barcode and opens the register modal.
const openModal = async () => {
  await renderApp(`/tasks/${TASK_ID}/count`);
  const u = userEvent.setup();
  await u.type(await screen.findByLabelText('الباركود'), '6290099{Enter}');
  await u.click(await screen.findByRole('button', { name: 'سجّل كمادة جديدة' }));
  return { u, dialog: await screen.findByRole('dialog', { name: 'تسجيل مادة غير معرّفة' }) };
};

describe('register an unknown item from the count page', () => {
  it('offers the action only for unknown barcodes and only with the create permission', async () => {
    session(['inventory.task.read', 'inventory.task.scan']);
    await renderApp(`/tasks/${TASK_ID}/count`);
    await userEvent.setup().type(await screen.findByLabelText('الباركود'), '6290099{Enter}');
    expect(await screen.findByText('سُجّل (باركود غير معرّف)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'سجّل كمادة جديدة' })).not.toBeInTheDocument();
  });

  it('uploads both photos with their purposes, then creates the request with their ids', async () => {
    let n = 0;
    const server = session(FULL, {
      'POST /files?purpose=product_photo': () =>
        ok({ id: `00000000-0000-4000-8000-00000000000${++n}` }),
      'POST /files?purpose=barcode_photo': () =>
        ok({ id: `00000000-0000-4000-8000-00000000000${++n}` }),
      'POST /pending-items': () => ok({ id: 'p1' }),
    });
    const { u, dialog } = await openModal();
    expect(within(dialog).getByLabelText('الباركود')).toHaveValue('6290099');
    await u.type(within(dialog).getByLabelText(/الاسم/), 'مادة جديدة');
    await u.type(within(dialog).getByLabelText('السعر'), '4.5');
    await u.upload(fileInput(dialog, 0), png('a.png'));
    await u.upload(fileInput(dialog, 1), png('b.png'));
    await u.click(within(dialog).getByRole('button', { name: 'إرسال للمراجعة' }));
    expect(await screen.findByText('أُرسلت المادة 6290099 للمراجعة.')).toBeInTheDocument();
    const body = server.calls.find((c) => c.key === 'POST /pending-items')?.body;
    expect(body).toEqual({
      barcode: '6290099',
      name: 'مادة جديدة',
      price: '4.5',
      quantity: '1',
      taskId: TASK_ID,
      productPhotoId: '00000000-0000-4000-8000-000000000001',
      barcodePhotoId: '00000000-0000-4000-8000-000000000002',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('photos are optional', async () => {
    const server = session(FULL, { 'POST /pending-items': () => ok({ id: 'p1' }) });
    const { u, dialog } = await openModal();
    await u.type(within(dialog).getByLabelText(/الاسم/), 'بدون صور');
    await u.click(within(dialog).getByRole('button', { name: 'إرسال للمراجعة' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === 'POST /pending-items')?.body).toEqual({
        barcode: '6290099',
        name: 'بدون صور',
        quantity: '1',
        taskId: TASK_ID,
      }),
    );
    expect(server.calls.some((c) => c.key.startsWith('POST /files'))).toBe(false);
  });

  it('refuses an empty name locally and sends nothing', async () => {
    const server = session(FULL);
    const { u, dialog } = await openModal();
    await u.click(within(dialog).getByRole('button', { name: 'إرسال للمراجعة' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('تحقق من الاسم والسعر');
    expect(server.calls.some((c) => c.key === 'POST /pending-items')).toBe(false);
  });

  it('hides the photo pickers without the upload permission', async () => {
    session(['inventory.task.read', 'inventory.task.scan', 'inventory.pending_item.create']);
    const { dialog } = await openModal();
    expect(within(dialog).queryByLabelText('صورة المنتج (اختيارية)')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/صلاحية رفع الصور/)).toBeInTheDocument();
  });

  it.each([
    ['PENDING_EXISTS', 'ينتظر المراجعة'],
    ['ITEM_EXISTS', 'صنف معرّف أصلاً'],
  ])('maps %s and keeps the modal open', async (code, text) => {
    session(FULL, { 'POST /pending-items': () => fail(409, code) });
    const { u, dialog } = await openModal();
    await u.type(within(dialog).getByLabelText(/الاسم/), 'x');
    await u.click(within(dialog).getByRole('button', { name: 'إرسال للمراجعة' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text);
  });

  it('a failed request after the upload does not upload the photo again on retry', async () => {
    let create = 0;
    const server = session(FULL, {
      'POST /files?purpose=product_photo': () => ok({ id: '00000000-0000-4000-8000-000000000001' }),
      'POST /pending-items': () => (++create === 1 ? fail(500, 'INTERNAL') : ok({ id: 'p1' })),
    });
    const { u, dialog } = await openModal();
    await u.type(within(dialog).getByLabelText(/الاسم/), 'x');
    await u.upload(fileInput(dialog, 0), png('a.png'));
    await u.click(within(dialog).getByRole('button', { name: 'إرسال للمراجعة' }));
    await within(dialog).findByRole('alert');
    await u.click(within(dialog).getByRole('button', { name: 'إرسال للمراجعة' }));
    await screen.findByText('أُرسلت المادة 6290099 للمراجعة.');
    expect(server.calls.filter((c) => c.key.startsWith('POST /files'))).toHaveLength(1);
  });

  it('has no accessibility violations', async () => {
    session(FULL);
    const { dialog } = await openModal();
    expect(
      await axe(dialog, { rules: { 'landmark-no-duplicate-banner': { enabled: false } } }),
    ).toHaveNoViolations();
  });
});
