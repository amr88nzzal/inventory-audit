import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

const item = (barcodes: { id: string; barcode: string }[] = []) => ({
  id: 'i1',
  barcode: '111',
  sku: null,
  name: 'عصير برتقال',
  price: null,
  supplier: null,
  category: null,
  accountNo: null,
  baseUnit: 'قطعة',
  tolerancePct: null,
  active: true,
  version: 2,
  units: [],
  barcodes,
  createdAt: '2026-01-01T00:00:00Z',
});
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    ...extra,
  });
const RW = ['inventory.item.read', 'inventory.item.update'];
const card = async () => {
  const heading = await screen.findByRole('heading', { name: 'باركودات الصنف' });
  return heading.closest('.mantine-Card-root') as HTMLElement;
};

describe('item barcodes card', () => {
  it('lists the aliases; a reader sees no add or remove controls', async () => {
    session(['inventory.item.read'], {
      'GET /items/i1': () => ok(item([{ id: 'b1', barcode: '999' }])),
    });
    await renderApp('/items/i1');
    const c = await card();
    expect(within(c).getByText('999')).toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'إضافة' })).not.toBeInTheDocument();
    expect(
      within(c).queryByRole('button', { name: /حذف الباركود البديل/ }),
    ).not.toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    session(RW, { 'GET /items/i1': () => ok(item()) });
    await renderApp('/items/i1');
    expect(within(await card()).getByText('لا باركودات بديلة')).toBeInTheDocument();
  });

  it('adds an alias (trimmed) and refreshes the list', async () => {
    let aliases: { id: string; barcode: string }[] = [];
    const server = session(RW, {
      'GET /items/i1': () => ok(item(aliases)),
      'POST /items/i1/barcodes': () => {
        aliases = [{ id: 'b1', barcode: '777' }];
        return { status: 201, body: { data: item(aliases), meta: {} } };
      },
    });
    await renderApp('/items/i1');
    const c = await card();
    const u = userEvent.setup();
    await u.type(within(c).getByLabelText('باركود بديل جديد'), ' 777 ');
    await u.click(within(c).getByRole('button', { name: 'إضافة' }));
    expect(await within(c).findByText('777')).toBeInTheDocument();
    expect(server.calls.find((c2) => c2.key === 'POST /items/i1/barcodes')?.body).toEqual({
      barcode: '777',
    });
  });

  it('refuses an empty or spaced barcode locally', async () => {
    const server = session(RW, { 'GET /items/i1': () => ok(item()) });
    await renderApp('/items/i1');
    const c = await card();
    const u = userEvent.setup();
    await u.click(within(c).getByRole('button', { name: 'إضافة' }));
    expect(await within(c).findByRole('alert')).toHaveTextContent('الباركود غير صالح');
    await u.type(within(c).getByLabelText('باركود بديل جديد'), 'a b');
    await u.click(within(c).getByRole('button', { name: 'إضافة' }));
    expect(server.calls.some((c2) => c2.key === 'POST /items/i1/barcodes')).toBe(false);
  });

  it('maps BARCODE_TAKEN to a clear message', async () => {
    session(RW, {
      'GET /items/i1': () => ok(item()),
      'POST /items/i1/barcodes': () => fail(409, 'BARCODE_TAKEN'),
    });
    await renderApp('/items/i1');
    const c = await card();
    const u = userEvent.setup();
    await u.type(within(c).getByLabelText('باركود بديل جديد'), '777');
    await u.click(within(c).getByRole('button', { name: 'إضافة' }));
    expect(await within(c).findByRole('alert')).toHaveTextContent('الباركود مستعمل');
  });

  it('removes an alias only after confirming the impact', async () => {
    let aliases = [{ id: 'b1', barcode: '999' }];
    const server = session(RW, {
      'GET /items/i1': () => ok(item(aliases)),
      'DELETE /items/i1/barcodes/b1': () => {
        aliases = [];
        return ok(item(aliases));
      },
    });
    await renderApp('/items/i1');
    const c = await card();
    const u = userEvent.setup();
    await u.click(within(c).getByRole('button', { name: 'حذف الباركود البديل 999' }));
    const dialog = await screen.findByRole('dialog', { name: 'حذف باركود بديل' });
    expect(dialog).toHaveTextContent('999');
    expect(server.calls.some((c2) => c2.key.startsWith('DELETE'))).toBe(false);
    await u.click(within(dialog).getByRole('button', { name: 'حذف' }));
    await waitFor(() => expect(within(c).queryByText('999')).not.toBeInTheDocument());
    expect(within(c).getByText('لا باركودات بديلة')).toBeInTheDocument();
  });

  it('groups primary, alias and pack barcodes with unit and factor', async () => {
    const withUnits = {
      ...item([{ id: 'b1', barcode: '999' }]),
      units: [
        { id: 'u1', name: 'صندوق', factor: '24', barcode: '111-BOX', templateId: null },
        { id: 'u2', name: 'كرتونة', factor: '12', barcode: null, templateId: null },
      ],
    };
    session(RW, { 'GET /items/i1': () => ok(withUnits) });
    await renderApp('/items/i1');
    const c = await card();
    expect(within(c).getByText('111')).toBeInTheDocument();
    expect(within(c).getByText('أساسي')).toBeInTheDocument();
    expect(within(c).getByText('999')).toBeInTheDocument();
    expect(within(c).getByText('111-BOX')).toBeInTheDocument();
    expect(within(c).getByText(/صندوق = 24 قطعة/)).toBeInTheDocument();
    expect(within(c).getByText('بلا باركود بعد')).toBeInTheDocument();
    expect(within(c).getByText(/كرتونة = 12 قطعة/)).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    session(RW, { 'GET /items/i1': () => ok(item([{ id: 'b1', barcode: '999' }])) });
    await renderApp('/items/i1');
    const c = await card();
    expect(await axe(c)).toHaveNoViolations();
  });
});
