import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

afterEach(() => vi.unstubAllGlobals());

const row = (n: number) => ({
  id: `i${n}`,
  barcode: `629000${n}`,
  sku: null,
  name: `صنف ${n}`,
  price: '1.0000',
  supplier: null,
  category: null,
  accountNo: null,
  baseUnit: 'قطعة',
  tolerancePct: '0',
  active: true,
  version: 1,
  units: [],
  createdAt: '2026-01-01T00:00:00Z',
});
const BASE = 'GET /items?page=1&pageSize=25&sort=name&dir=asc';
const list = (total = 3) => ({
  body: {
    data: [row(1), row(2), row(3)],
    meta: { page: 1, pageSize: 25, total, totalPages: 1 },
  },
});
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    [BASE]: () => list(),
    ...extra,
  });
const DEL = ['inventory.item.read', 'inventory.item.delete'];
const bulkCalls = (calls: { key: string; body: unknown }[]) =>
  calls.filter((c) => c.key === 'POST /items/bulk-delete');

describe('items bulk delete', () => {
  it('shows no checkboxes or delete actions without the delete permission', async () => {
    session(['inventory.item.read']);
    await renderApp('/items');
    await screen.findByRole('link', { name: '6290001' });
    expect(screen.queryByRole('checkbox', { name: /تحديد/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /حذف كل المطابق/ })).not.toBeInTheDocument();
  });

  it('has no a11y violations with the selection column', async () => {
    session(DEL);
    const { container } = await renderApp('/items');
    await screen.findByRole('link', { name: '6290001' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('deletes only the selected rows after a confirmation stating the count', async () => {
    const server = session(DEL, {
      'POST /items/bulk-delete': () => ok({ deleted: 2 }),
    });
    await renderApp('/items');
    const u = userEvent.setup();
    await screen.findByRole('link', { name: '6290001' });
    expect(screen.queryByRole('button', { name: /حذف المحدد/ })).not.toBeInTheDocument();
    await u.click(screen.getByRole('checkbox', { name: 'تحديد 6290001' }));
    await u.click(screen.getByRole('checkbox', { name: 'تحديد 6290003' }));
    await u.click(screen.getByRole('button', { name: 'حذف المحدد (2)' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('سيُحذف 2 صنف محدد');
    await u.click(within(dialog).getByRole('button', { name: 'إلغاء' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bulkCalls(server.calls)).toHaveLength(0);

    await u.click(screen.getByRole('button', { name: 'حذف المحدد (2)' }));
    await u.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'حذف' }));
    await waitFor(() => expect(bulkCalls(server.calls)).toHaveLength(1));
    expect(bulkCalls(server.calls)[0]?.body).toEqual({ ids: ['i1', 'i3'] });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // الاختيار يُفرَّغ بعد النجاح. Selection is cleared after success.
    expect(screen.queryByRole('button', { name: /حذف المحدد/ })).not.toBeInTheDocument();
  });

  it('select-all-on-page selects every row', async () => {
    session(DEL);
    await renderApp('/items');
    const u = userEvent.setup();
    await screen.findByRole('link', { name: '6290001' });
    await u.click(screen.getByRole('checkbox', { name: 'تحديد كل صفوف الصفحة' }));
    expect(screen.getByRole('button', { name: 'حذف المحدد (3)' })).toBeInTheDocument();
    await u.click(screen.getByRole('checkbox', { name: 'تحديد كل صفوف الصفحة' }));
    expect(screen.queryByRole('button', { name: /حذف المحدد/ })).not.toBeInTheDocument();
  });

  it('delete-all needs the count typed, then sends the filter and the expected count', async () => {
    const server = session(DEL, {
      'POST /items/bulk-delete': () => ok({ deleted: 3 }),
    });
    await renderApp('/items');
    const u = userEvent.setup();
    await screen.findByRole('link', { name: '6290001' });
    await u.click(screen.getByRole('button', { name: 'حذف كل المطابق (3)' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('سيُحذف 3 صنف');
    const confirm = within(dialog).getByRole('button', { name: 'حذف' });
    expect(confirm).toBeDisabled();
    await u.type(within(dialog).getByLabelText('للتأكيد اكتب العدد 3'), '2');
    expect(confirm).toBeDisabled();
    await u.clear(within(dialog).getByLabelText('للتأكيد اكتب العدد 3'));
    await u.type(within(dialog).getByLabelText('للتأكيد اكتب العدد 3'), '3');
    expect(confirm).toBeEnabled();
    await u.click(confirm);
    await waitFor(() => expect(bulkCalls(server.calls)).toHaveLength(1));
    expect(bulkCalls(server.calls)[0]?.body).toEqual({ filter: {}, expectedCount: 3 });
  });

  it('passes the active filters and shows a translated message when the count changed', async () => {
    const key =
      'GET /items?page=1&pageSize=25&sort=name&dir=asc&category=%D8%A3%D9%84%D8%A8%D8%A7%D9%86';
    const server = session(DEL, {
      [key]: () => list(3),
      'POST /items/bulk-delete': () => fail(409, 'COUNT_CHANGED'),
    });
    await renderApp('/items?category=%D8%A3%D9%84%D8%A8%D8%A7%D9%86');
    const u = userEvent.setup();
    await screen.findByRole('link', { name: '6290001' });
    await u.click(screen.getByRole('button', { name: 'حذف كل المطابق (3)' }));
    const dialog = await screen.findByRole('dialog');
    await u.type(within(dialog).getByLabelText('للتأكيد اكتب العدد 3'), '3');
    await u.click(within(dialog).getByRole('button', { name: 'حذف' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('تغيّر عدد الأصناف');
    expect(bulkCalls(server.calls)[0]?.body).toEqual({
      filter: { category: 'ألبان' },
      expectedCount: 3,
    });
  });
});
