import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

const template = {
  id: 't1',
  name: 'صندوق',
  defaultFactor: '24',
  description: 'صندوق مياه',
  itemCount: 3,
  version: 1,
  createdAt: '2026-01-01T00:00:00Z',
};
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    ...extra,
  });
const RW = ['inventory.item.read', 'inventory.item.update'];

describe('units screen', () => {
  it('lists company templates with factor and usage; a reader sees no controls', async () => {
    session(['inventory.item.read'], { 'GET /unit-templates': () => ok([template]) });
    await renderApp('/units');
    expect(await screen.findByRole('heading', { name: 'الوحدات' })).toBeInTheDocument();
    expect(screen.getByText('صندوق')).toBeInTheDocument();
    expect(screen.getByText('×24')).toBeInTheDocument();
    expect(screen.getByText('يستعمله 3 صنف')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'قالب وحدة جديد' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'تطبيق على صنف' })).not.toBeInTheDocument();
  });

  it('creates a template', async () => {
    let rows: (typeof template)[] = [];
    const server = session(RW, {
      'GET /unit-templates': () => ok(rows),
      'POST /unit-templates': (body) => {
        rows = [{ ...template, ...(body as object), id: 't2', itemCount: 0 }];
        return { status: 201, body: { data: rows[0], meta: {} } };
      },
    });
    await renderApp('/units');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'قالب وحدة جديد' }));
    const dialog = await screen.findByRole('dialog', { name: 'قالب وحدة جديد' });
    await u.type(within(dialog).getByLabelText(/اسم الوحدة/), 'كرتونة');
    await u.type(within(dialog).getByLabelText(/المعامل الافتراضي بالنسبة للوحدة الأساسية/), '12');
    await u.click(within(dialog).getByRole('button', { name: 'حفظ' }));
    expect(await screen.findByText('كرتونة')).toBeInTheDocument();
    expect(server.calls.find((c) => c.key === 'POST /unit-templates')?.body).toEqual({
      name: 'كرتونة',
      defaultFactor: '12',
    });
  });

  it('applies a template to an item with its box barcode', async () => {
    const server = session(RW, {
      'GET /unit-templates': () => ok([template]),
      'GET /items?q=&pageSize=20&includeHidden=true': () =>
        ok([{ id: 'i1', name: 'مياه', barcode: '6291001' }]),
      'POST /unit-templates/t1/apply': () => ok({ id: 'i1' }),
    });
    await renderApp('/units');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'تطبيق على صنف' }));
    const dialog = await screen.findByRole('dialog', { name: 'تطبيق «صندوق» على صنف' });
    await u.click(within(dialog).getByRole('combobox', { name: /الصنف/ }));
    await u.type(within(dialog).getByRole('combobox', { name: /الصنف/ }), 'مياه');
    await u.click(await screen.findByRole('option', { name: /مياه/, hidden: true }));
    await u.type(within(dialog).getByLabelText(/باركود الوحدة لهذا الصنف/), '6291001-BOX');
    await u.click(within(dialog).getByRole('button', { name: 'تطبيق على صنف' }));
    expect(await screen.findByText('طُبّق القالب على الصنف')).toBeInTheDocument();
    expect(server.calls.find((c) => c.key === 'POST /unit-templates/t1/apply')?.body).toEqual({
      itemId: 'i1',
      barcode: '6291001-BOX',
    });
  });

  it('has no accessibility violations', async () => {
    session(RW, { 'GET /unit-templates': () => ok([template]) });
    const { container } = await renderApp('/units');
    await screen.findByText('صندوق');
    expect(await axe(container)).toHaveNoViolations();
  });
});
