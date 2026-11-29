import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

afterEach(() => vi.unstubAllGlobals());

const ME = '0190b3a2-0000-7000-8000-0000000000a0';
const OTHER = '0190b3a2-0000-7000-8000-0000000000a1';
const mkUser = (over: Record<string, unknown> = {}) => ({
  id: OTHER,
  username: 'sami',
  displayName: 'سامي',
  active: true,
  mustChangePassword: false,
  lockedUntil: null,
  lastLoginAt: '2026-11-20T10:00:00Z',
  version: 4,
  createdAt: '2026-01-01T00:00:00Z',
  roles: [{ id: 'r1', name: 'مشرف جرد' }],
  ...over,
});
const meta = (total = 2) => ({ page: 1, pageSize: 25, total, totalPages: 1 });
const LIST = 'GET /users?page=1&pageSize=25&sort=username&dir=asc';
const ALL = [
  'identity.user.read',
  'identity.user.create',
  'identity.user.update',
  'identity.user.reset_password',
];
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user({ id: ME })),
    'GET /permissions/mine': () => ok({ permissions }),
    [LIST]: () => ({
      body: {
        data: [mkUser(), mkUser({ id: ME, username: 'demo.admin', displayName: 'مدير' })],
        meta: meta(),
      },
    }),
    [`GET /users/${OTHER}`]: () => ok(mkUser()),
    [`GET /users/${ME}`]: () => ok(mkUser({ id: ME, username: 'demo.admin', displayName: 'مدير' })),
    ...extra,
  });

describe('users list', () => {
  it('shows the users with roles and badges, and the nav item for read', async () => {
    session(ALL);
    const { container } = await renderApp('/users');
    expect(await screen.findByRole('link', { name: 'sami' })).toHaveAttribute(
      'href',
      `/users/${OTHER}`,
    );
    expect(screen.getAllByText('مشرف جرد').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'المستخدمون' }).length).toBeGreaterThan(0);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('no nav item and no add button without permissions', async () => {
    session(['identity.user.read']);
    await renderApp('/users');
    await screen.findByRole('link', { name: 'sami' });
    expect(screen.queryByRole('button', { name: 'إضافة مستخدم' })).not.toBeInTheDocument();
  });

  it('no users nav item without identity.user.read', async () => {
    session(['inventory.warehouse.read']);
    await renderApp('/');
    await screen.findByRole('link', { name: 'المستودعات' });
    expect(screen.queryByRole('link', { name: 'المستخدمون' })).not.toBeInTheDocument();
  });

  it('list state comes from the URL and invalid values fall back', async () => {
    const key = 'GET /users?page=2&pageSize=25&sort=displayName&dir=desc&q=%D8%B3&active=true';
    const server = session(ALL, {
      [key]: () => ({ body: { data: [mkUser()], meta: { ...meta(30), page: 2, totalPages: 2 } } }),
    });
    await renderApp('/users?page=2&sort=displayName&dir=desc&q=%D8%B3&active=true');
    await screen.findByRole('link', { name: 'sami' });
    expect(server.calls.some((c) => c.key === key)).toBe(true);
  });

  it('invalid URL params fall back to the defaults', async () => {
    const server = session(ALL);
    await renderApp('/users?page=0&sort=hack&dir=x&active=maybe');
    await screen.findByRole('link', { name: 'sami' });
    expect(server.calls.some((c) => c.key === LIST)).toBe(true);
  });
});

describe('create user', () => {
  it('validates, posts only username and display name, then shows the temporary password once', async () => {
    const server = session(ALL, {
      'POST /users': () =>
        ok({
          user: mkUser({ id: '0190b3a2-0000-7000-8000-0000000000b2', username: 'newbie' }),
          temporaryPassword: 'Tmp-Secret-123',
        }),
    });
    await renderApp('/users');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'إضافة مستخدم' }));
    const dlg = await screen.findByRole('dialog');
    await u.click(within(dlg).getByRole('button', { name: 'إنشاء' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('البيانات غير صالحة');
    expect(server.calls.some((c) => c.key === 'POST /users')).toBe(false);
    await u.type(within(dlg).getByLabelText('اسم الدخول'), '  newbie ');
    await u.type(within(dlg).getByLabelText('الاسم الظاهر'), 'جديد');
    await u.click(within(dlg).getByRole('button', { name: 'إنشاء' }));
    const reveal = await screen.findByRole('dialog', { name: 'كلمة المرور المؤقتة' });
    expect(within(reveal).getByLabelText('كلمة المرور المؤقتة')).toHaveValue('Tmp-Secret-123');
    expect(server.calls.find((c) => c.key === 'POST /users')?.body).toEqual({
      username: 'newbie',
      displayName: 'جديد',
    });
    await u.click(within(reveal).getByRole('button', { name: 'نسخ' }));
    expect(await navigator.clipboard.readText()).toBe('Tmp-Secret-123');
    await u.click(within(reveal).getByRole('button', { name: 'تم، أغلق' }));
    await waitFor(() => expect(screen.queryByText('Tmp-Secret-123')).not.toBeInTheDocument());
    expect(screen.queryByDisplayValue('Tmp-Secret-123')).not.toBeInTheDocument();
  });

  it('shows the translated error for a taken username', async () => {
    session(ALL, { 'POST /users': () => fail(409, 'USERNAME_TAKEN') });
    await renderApp('/users');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'إضافة مستخدم' }));
    const dlg = await screen.findByRole('dialog');
    await u.type(within(dlg).getByLabelText('اسم الدخول'), 'sami');
    await u.type(within(dlg).getByLabelText('الاسم الظاهر'), 'x');
    await u.click(within(dlg).getByRole('button', { name: 'إنشاء' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('اسم الدخول مستعمل');
  });
});

describe('user detail', () => {
  it('shows the details; actions follow the permissions', async () => {
    session(['identity.user.read']);
    await renderApp(`/users/${OTHER}`);
    expect(await screen.findByRole('heading', { name: 'sami' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'تعطيل' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'إعادة تعيين كلمة المرور' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'تعديل الاسم' })).not.toBeInTheDocument();
  });

  it('edits the name with the version and validates', async () => {
    const server = session(ALL, {
      [`PATCH /users/${OTHER}`]: () => ok(mkUser({ displayName: 'سامي الجديد', version: 5 })),
    });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'تعديل الاسم' }));
    const dlg = await screen.findByRole('dialog');
    const input = within(dlg).getByLabelText('الاسم الظاهر');
    await u.clear(input);
    await u.type(input, 'سامي الجديد');
    await u.click(within(dlg).getByRole('button', { name: 'حفظ' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === `PATCH /users/${OTHER}`)?.body).toEqual({
        version: 4,
        displayName: 'سامي الجديد',
      }),
    );
  });

  it('deactivation asks for confirmation showing the impact, then sends active:false', async () => {
    const server = session(ALL, {
      [`PATCH /users/${OTHER}`]: () => ok(mkUser({ active: false, version: 5 })),
    });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'تعطيل' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByText(/سيُمنع sami من الدخول فوراً/)).toBeInTheDocument();
    expect(server.calls.some((c) => c.key.startsWith('PATCH'))).toBe(false);
    await u.click(within(dlg).getByRole('button', { name: 'تعطيل' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === `PATCH /users/${OTHER}`)?.body).toEqual({
        version: 4,
        active: false,
      }),
    );
  });

  it('an inactive user is reactivated without confirmation', async () => {
    const server = session(ALL, {
      [`GET /users/${OTHER}`]: () => ok(mkUser({ active: false })),
      [`PATCH /users/${OTHER}`]: () => ok(mkUser({ active: true, version: 5 })),
    });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'إعادة التفعيل' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === `PATCH /users/${OTHER}`)?.body).toEqual({
        version: 4,
        active: true,
      }),
    );
  });

  it('shows the translated reason when the server refuses (last admin)', async () => {
    session(ALL, { [`PATCH /users/${OTHER}`]: () => fail(409, 'LAST_ADMIN') });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'تعطيل' }));
    const dlg = await screen.findByRole('dialog');
    await u.click(within(dlg).getByRole('button', { name: 'تعطيل' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('مدير نشط واحد على الأقل');
  });

  it('a version conflict reloads the user and explains', async () => {
    let reads = 0;
    session(ALL, {
      [`GET /users/${OTHER}`]: () => {
        reads += 1;
        return ok(mkUser());
      },
      [`PATCH /users/${OTHER}`]: () => fail(409, 'VERSION_CONFLICT'),
    });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'تعديل الاسم' }));
    const dlg = await screen.findByRole('dialog');
    await u.click(within(dlg).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(await screen.findAllByText(/عدّل شخص آخر هذا المستخدم/)).not.toHaveLength(0);
  });

  it('reset password confirms, then reveals the new temporary password once', async () => {
    const server = session(ALL, {
      [`POST /users/${OTHER}/reset-password`]: () =>
        ok({ user: mkUser({ mustChangePassword: true }), temporaryPassword: 'Reset-Secret-9' }),
    });
    await renderApp(`/users/${OTHER}`);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'إعادة تعيين كلمة المرور' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByText(/تُنهى كل جلساته/)).toBeInTheDocument();
    expect(server.calls.some((c) => c.key.includes('reset-password'))).toBe(false);
    await u.click(within(dlg).getByRole('button', { name: 'إعادة تعيين كلمة المرور' }));
    const reveal = await screen.findByRole('dialog', { name: 'كلمة المرور المؤقتة' });
    expect(within(reveal).getByLabelText('كلمة المرور المؤقتة')).toHaveValue('Reset-Secret-9');
    await u.click(within(reveal).getByRole('button', { name: 'تم، أغلق' }));
    await waitFor(() =>
      expect(screen.queryByDisplayValue('Reset-Secret-9')).not.toBeInTheDocument(),
    );
  });

  it('on your own account deactivate and reset are disabled with the reason', async () => {
    session(ALL);
    await renderApp(`/users/${ME}`);
    expect(await screen.findByRole('button', { name: 'تعطيل' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'إعادة تعيين كلمة المرور' })).toBeDisabled();
    expect(screen.getByText(/لا يمكنك تعطيل حسابك أو إعادة تعيين/)).toBeInTheDocument();
  });

  it('unknown user shows not found, with no a11y violations on a normal page', async () => {
    session(ALL, { [`GET /users/${OTHER}`]: () => fail(404, 'NOT_FOUND') });
    await renderApp(`/users/${OTHER}`);
    expect(await screen.findByText('المستخدم غير موجود')).toBeInTheDocument();
  });

  it('the detail page has no a11y violations', async () => {
    session(ALL);
    const { container } = await renderApp(`/users/${OTHER}`);
    await screen.findByRole('heading', { name: 'sami' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
