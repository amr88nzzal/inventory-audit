import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

const pending = {
  id: 'p1',
  barcode: '6290001',
  name: 'مادة جديدة',
  price: null,
  note: null,
  productPhotoId: null,
  barcodePhotoId: null,
  status: 'pending',
  itemId: null,
  quantity: null,
  unitName: null,
  taskId: null,
  taskNo: null,
  taskTitle: null,
  locationId: null,
  locationCode: null,
  locationName: null,
  supplier: null,
  category: null,
  accountNo: null,
  reviewNote: null,
  reviewedAt: null,
  version: 3,
  createdAt: '2026-11-30T10:00:00Z',
  createdByName: 'سامي',
};
const ITEMS = [
  { id: 'i1', name: 'عصير برتقال', barcode: '111' },
  { id: 'i2', name: 'عصير تفاح', barcode: '222' },
];
const LIST = 'GET /pending-items?page=1&pageSize=25&status=pending';
const FULL = [
  'inventory.pending_item.read',
  'inventory.pending_item.review',
  'inventory.item.create',
  'inventory.item.update',
];
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    [LIST]: () => ({
      body: {
        data: [pending],
        meta: { page: 1, pageSize: 25, total: 1, totalPages: 1 },
      },
    }),
    'GET /items?page=1&pageSize=10&sort=name&active=true&q=%D8%B9%D8%B5%D9%8A%D8%B1': () =>
      ok(ITEMS),
    ...extra,
  });
const open = async () => {
  await renderApp('/pending-items');
  const u = userEvent.setup();
  await u.click(await screen.findByRole('button', { name: '6290001' }));
  return { u, dialog: await screen.findByRole('dialog', { name: /مراجعة المادة/ }) };
};
const pick = async (u: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: RegExp) => {
  await u.click(within(dialog).getByRole('combobox', { name: 'الصنف' }));
  await u.type(within(dialog).getByRole('combobox', { name: 'الصنف' }), 'عصير');
  await u.click(await screen.findByRole('option', { name, hidden: true }));
};

describe('link an unknown item to an existing item', () => {
  it('is offered only with item.update', async () => {
    session(FULL.filter((p) => p !== 'inventory.item.update'));
    const { dialog } = await open();
    expect(within(dialog).queryByText('أو اربطها بصنف موجود')).not.toBeInTheDocument();
  });

  it('is offered only to reviewers', async () => {
    session(['inventory.pending_item.read', 'inventory.item.update']);
    const { dialog } = await open();
    expect(within(dialog).queryByText('أو اربطها بصنف موجود')).not.toBeInTheDocument();
  });

  it('searches on the server, confirms with the impact, then links with the version', async () => {
    const server = session(FULL, {
      'POST /pending-items/p1/link': () => ok({ ...pending, status: 'approved', itemId: 'i2' }),
    });
    const { u, dialog } = await open();
    const link = within(dialog).getByRole('button', { name: 'ربط بالصنف' });
    expect(link).toBeDisabled();
    await pick(u, dialog, /عصير تفاح/);
    expect(link).toBeEnabled();
    await u.click(link);
    const confirm = await screen.findByRole('dialog', { name: 'ربط بصنف قائم' });
    expect(confirm).toHaveTextContent('6290001');
    expect(confirm).toHaveTextContent('عصير تفاح (222)');
    expect(server.calls.some((c) => c.key === 'POST /pending-items/p1/link')).toBe(false);
    await u.click(within(confirm).getByRole('button', { name: 'ربط بالصنف' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === 'POST /pending-items/p1/link')?.body).toEqual({
        version: 3,
        itemId: 'i2',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('does not search before two characters', async () => {
    const server = session(FULL);
    const { u, dialog } = await open();
    await u.type(within(dialog).getByRole('combobox', { name: 'الصنف' }), 'ع');
    await new Promise((r) => setTimeout(r, 450));
    expect(server.calls.some((c) => c.key.startsWith('GET /items'))).toBe(false);
  });

  it.each([
    ['BARCODE_TAKEN', 409, 'صار لهذا الباركود صنف'],
    ['ALREADY_REVIEWED', 409, 'سبق اتخاذ القرار'],
    ['VERSION_CONFLICT', 409, 'عدّل أحد غيرك'],
    ['NOT_FOUND', 404, 'الصنف أو الطلب غير موجود'],
  ])('maps %s to a clear message and keeps the dialog open', async (code, status, text) => {
    session(FULL, { 'POST /pending-items/p1/link': () => fail(status, code) });
    const { u, dialog } = await open();
    await pick(u, dialog, /عصير برتقال/);
    await u.click(within(dialog).getByRole('button', { name: 'ربط بالصنف' }));
    const confirm = await screen.findByRole('dialog', { name: 'ربط بصنف قائم' });
    await u.click(within(confirm).getByRole('button', { name: 'ربط بالصنف' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(text);
  });

  it('has no accessibility violations', async () => {
    session(FULL);
    const { dialog } = await open();
    expect(
      await axe(dialog, { rules: { 'landmark-no-duplicate-banner': { enabled: false } } }),
    ).toHaveNoViolations();
  });
});
