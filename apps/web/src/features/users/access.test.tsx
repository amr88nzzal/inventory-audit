import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

const ME = '0190b3a2-0000-7000-8000-0000000000a0';
const OTHER = '0190b3a2-0000-7000-8000-0000000000a1';
const R1 = '0190b3a2-0000-7000-8000-0000000000c1';
const R2 = '0190b3a2-0000-7000-8000-0000000000c2';
const W1 = '0190b3a2-0000-7000-8000-0000000000d1';
const W2 = '0190b3a2-0000-7000-8000-0000000000d2';
const mkUser = () => ({
  id: OTHER,
  username: 'sami',
  displayName: 'سامي',
  active: true,
  mustChangePassword: false,
  lockedUntil: null,
  lastLoginAt: null,
  version: 4,
  createdAt: '2026-01-01T00:00:00Z',
  roles: [{ id: R1, name: 'مشرف جرد' }],
});
const wh = (id: string, code: string, name: string) => ({
  id,
  code,
  name,
  active: true,
  version: 1,
  createdAt: '2026-01-01T00:00:00Z',
});
const ROLES_PERMS = ['identity.user.read', 'identity.user.assign_role', 'identity.role.read'];
const SCOPE_PERMS = [
  'identity.user.read',
  'identity.user.assign_warehouse',
  'inventory.warehouse.read',
];
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user({ id: ME })),
    'GET /permissions/mine': () => ok({ permissions }),
    [`GET /users/${OTHER}`]: () => ok(mkUser()),
    'GET /roles': () =>
      ok([
        { id: R1, name: 'مشرف جرد' },
        { id: R2, name: 'موظف جرد' },
      ]),
    [`GET /users/${OTHER}/warehouses`]: () => ok([W1]),
    'GET /warehouses?page=1&pageSize=100&active=true&sort=name': () =>
      ok([wh(W1, 'MAIN', 'الرئيسي'), wh(W2, 'BR1', 'الفرع')]),
    ...extra,
  });
const openAndPick = async (
  u: ReturnType<typeof userEvent.setup>,
  label: string,
  option: string,
) => {
  const box = (await screen.findAllByLabelText(label)).find(
    (e) => e.tagName === 'INPUT',
  ) as HTMLElement;
  await u.click(box);
  const opt = await waitFor(() => {
    const f = Array.from(document.querySelectorAll('[role=option]')).filter((e) =>
      (e.textContent ?? '').includes(option),
    );
    if (!f.length) throw new Error('no option');
    return f[f.length - 1] as HTMLElement;
  });
  await u.click(opt);
};

describe('user roles', () => {
  it('without assign_role the roles are plain text and /roles is never requested', async () => {
    const server = session(['identity.user.read']);
    await renderApp(`/users/${OTHER}`);
    expect(await screen.findByText('مشرف جرد')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'حفظ الأدوار' })).not.toBeInTheDocument();
    expect(server.calls.some((c) => c.key === 'GET /roles')).toBe(false);
  });

  it('assigns roles: save is disabled until a change, then PUTs the full list', async () => {
    const server = session(ROLES_PERMS, { [`PUT /users/${OTHER}/roles`]: () => ok([]) });
    const { container } = await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    const save = await screen.findByRole('button', { name: 'حفظ الأدوار' });
    expect(save).toBeDisabled();
    await openAndPick(u, 'الأدوار', 'موظف جرد');
    expect(save).toBeEnabled();
    await u.click(save);
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === `PUT /users/${OTHER}/roles`)?.body).toEqual({
        roleIds: [R1, R2],
      }),
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the translated reason when the server refuses (last admin / escalation)', async () => {
    session(ROLES_PERMS, {
      [`PUT /users/${OTHER}/roles`]: () => fail(403, 'PERMISSION_ESCALATION'),
    });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await openAndPick(u, 'الأدوار', 'موظف جرد');
    await u.click(await screen.findByRole('button', { name: 'حفظ الأدوار' }));
    expect(
      await screen.findByText('لا يمكنك إدارة مستخدم يملك صلاحيات لا تملكها.'),
    ).toBeInTheDocument();
  });

  it('without role.read the editor explains instead of failing silently', async () => {
    session(['identity.user.read', 'identity.user.assign_role'], {
      'GET /roles': () => fail(403, 'FORBIDDEN'),
    });
    await renderApp(`/users/${OTHER}`);
    expect(await screen.findByText('لا تملك صلاحية عرض الأدوار لتعديلها.')).toBeInTheDocument();
  });
});

describe('user warehouse scope', () => {
  it('hidden without assign_warehouse and nothing is requested', async () => {
    const server = session(['identity.user.read']);
    await renderApp(`/users/${OTHER}`);
    await screen.findByRole('heading', { name: 'sami' });
    expect(screen.queryByText('نطاق المستودعات')).not.toBeInTheDocument();
    expect(server.calls.some((c) => c.key.endsWith('/warehouses'))).toBe(false);
  });

  it('shows the current scope and saves a changed list', async () => {
    const server = session(SCOPE_PERMS, { [`PUT /users/${OTHER}/warehouses`]: () => ok([W1, W2]) });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    expect(await screen.findByText('مقيَّد بـ 1 مستودع؛ لا يرى غيرها.')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'حفظ النطاق' });
    expect(save).toBeDisabled();
    await openAndPick(u, 'المستودعات المسموحة', 'BR1');
    await u.click(save);
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === `PUT /users/${OTHER}/warehouses`)?.body).toEqual({
        warehouseIds: [W1, W2],
      }),
    );
  });

  it('clearing a restricted scope (= all warehouses) needs confirmation showing the impact', async () => {
    const server = session(SCOPE_PERMS, { [`PUT /users/${OTHER}/warehouses`]: () => ok([]) });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await screen.findByText('مقيَّد بـ 1 مستودع؛ لا يرى غيرها.');
    const pill = await waitFor(() => {
      const el = document.querySelector('.mantine-Pill-root');
      if (!el) throw new Error('no pill');
      return el as HTMLElement;
    });
    await u.click(within(pill).getByRole('button', { hidden: true }));
    const save = screen.getByRole('button', { name: 'حفظ النطاق' });
    await waitFor(() => expect(save).toBeEnabled());
    await u.click(save);
    const dlg = await screen.findByRole('dialog');
    expect(
      within(dlg).getByText(/سيصبح sami قادراً على رؤية كل مستودعات الشركة/),
    ).toBeInTheDocument();
    expect(server.calls.some((c) => c.key.startsWith('PUT'))).toBe(false);
    await u.click(within(dlg).getByRole('button', { name: 'رفع القيد' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === `PUT /users/${OTHER}/warehouses`)?.body).toEqual({
        warehouseIds: [],
      }),
    );
  });

  it('shows the translated reason when the actor scope is restricted', async () => {
    session(SCOPE_PERMS, {
      [`PUT /users/${OTHER}/warehouses`]: () => fail(403, 'SCOPE_RESTRICTED'),
    });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await screen.findByText('مقيَّد بـ 1 مستودع؛ لا يرى غيرها.');
    await openAndPick(u, 'المستودعات المسموحة', 'BR1');
    await u.click(screen.getByRole('button', { name: 'حفظ النطاق' }));
    expect(
      await screen.findByText('نطاقك مقيَّد؛ لا تمنح إلا مستودعات داخل نطاقك.'),
    ).toBeInTheDocument();
  });
});
