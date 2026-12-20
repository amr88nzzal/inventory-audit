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
const TEMPLATES = [
  {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'صندوق',
    defaultFactor: '24',
    description: null,
    itemCount: 0,
    version: 1,
    createdAt: '2026-01-01T00:00:00Z',
  },
];
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    'GET /unit-templates': () => ok(TEMPLATES),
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

  it('adds a pack barcode by choosing the unit from the company dropdown', async () => {
    const server = session(RW, {
      'GET /items/i1': () => ok(item()),
      'PATCH /items/i1': () => ok(item()),
    });
    await renderApp('/items/i1');
    const c = await card();
    const u = userEvent.setup();
    await u.type(within(c).getByLabelText('باركود بديل جديد'), '111-BOX');
    await u.click(within(c).getByRole('combobox', { name: /نوع الباركود/ }));
    await u.click(await screen.findByRole('option', { name: /وحدة تعبئة/, hidden: true }));
    await u.click(within(c).getByRole('combobox', { name: /اسم الوحدة/ }));
    await u.click(await screen.findByRole('option', { name: 'صندوق ×24', hidden: true }));
    expect(within(c).getByLabelText(/المعامل بالنسبة/)).toHaveValue('24');
    await u.click(within(c).getByRole('button', { name: 'إضافة' }));
    await waitFor(() =>
      expect(server.calls.find((c2) => c2.key === 'PATCH /items/i1')?.body).toMatchObject({
        units: [
          {
            name: 'صندوق',
            factor: '24',
            barcode: '111-BOX',
            templateId: '33333333-3333-4333-8333-333333333333',
          },
        ],
      }),
    );
  });

  it('creates a new company unit inline from the dropdown and selects it', async () => {
    let templates = [...TEMPLATES];
    const server = session(RW, {
      'GET /items/i1': () => ok(item()),
      'GET /unit-templates': () => ok(templates),
      'POST /unit-templates': () => {
        const created = {
          id: '44444444-4444-4444-8444-444444444444',
          name: 'طبلية',
          defaultFactor: '960',
          description: null,
          itemCount: 0,
          version: 1,
          createdAt: '2026-01-01T00:00:00Z',
        };
        templates = [...templates, created];
        return { status: 201, body: { data: created, meta: {} } };
      },
      'PATCH /items/i1': () => ok(item()),
    });
    await renderApp('/items/i1');
    const c = await card();
    const u = userEvent.setup();
    await u.click(within(c).getByRole('combobox', { name: /نوع الباركود/ }));
    await u.click(await screen.findByRole('option', { name: /وحدة تعبئة/, hidden: true }));
    await u.click(within(c).getByRole('combobox', { name: /اسم الوحدة/ }));
    await u.click(await screen.findByRole('option', { name: 'وحدة جديدة…', hidden: true }));
    await u.type(within(c).getByRole('textbox', { name: /^اسم الوحدة$/ }), 'طبلية');
    await u.type(within(c).getByLabelText(/المعامل الافتراضي/), '960');
    await u.click(within(c).getByRole('button', { name: 'إنشاء الوحدة واختيارها' }));
    await waitFor(() =>
      expect(server.calls.find((c2) => c2.key === 'POST /unit-templates')?.body).toEqual({
        name: 'طبلية',
        defaultFactor: '960',
      }),
    );
    expect(within(c).getByLabelText(/المعامل بالنسبة/)).toHaveValue('960');
    await u.click(within(c).getByRole('button', { name: 'إضافة' }));
    await waitFor(() =>
      expect(server.calls.find((c2) => c2.key === 'PATCH /items/i1')?.body).toMatchObject({
        units: [
          { name: 'طبلية', factor: '960', templateId: '44444444-4444-4444-8444-444444444444' },
        ],
      }),
    );
  });

  it('keeps a current unlinked unit visible in the dropdown and savable', async () => {
    const withUnit = {
      ...item(),
      units: [{ id: 'u1', name: 'صندوق', factor: '24', barcode: '111-BOX', templateId: null }],
    };
    const server = session(RW, {
      'GET /items/i1': () => ok(withUnit),
      'PATCH /items/i1': () => ok(withUnit),
    });
    await renderApp('/items/i1');
    const c = await card();
    const u = userEvent.setup();
    await u.click(within(c).getByRole('button', { name: 'تعديل الباركود 111-BOX' }));
    const dialog = await screen.findByRole('dialog', { name: 'تعديل وحدة التعبئة' });
    expect(within(dialog).getByRole('combobox', { name: /اسم الوحدة/ })).toHaveValue(
      'صندوق (حالية، بلا قالب)',
    );
    await u.click(within(dialog).getByRole('button', { name: 'حفظ' }));
    await waitFor(() =>
      expect(server.calls.find((c2) => c2.key === 'PATCH /items/i1')?.body).toMatchObject({
        units: [{ id: 'u1', name: 'صندوق', factor: '24', templateId: null }],
      }),
    );
  });

  it('explains when no company units exist yet', async () => {
    session(RW, {
      'GET /items/i1': () => ok(item()),
      'GET /unit-templates': () => ok([]),
    });
    await renderApp('/items/i1');
    const c = await card();
    const u = userEvent.setup();
    await u.click(within(c).getByRole('combobox', { name: /نوع الباركود/ }));
    await u.click(await screen.findByRole('option', { name: /وحدة تعبئة/, hidden: true }));
    expect(await within(c).findByText(/لا وحدات معرّفة في الشركة بعد/)).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    session(RW, { 'GET /items/i1': () => ok(item([{ id: 'b1', barcode: '999' }])) });
    await renderApp('/items/i1');
    const c = await card();
    expect(await axe(c)).toHaveNoViolations();
  });
});
