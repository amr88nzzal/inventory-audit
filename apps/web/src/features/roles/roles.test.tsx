import { PERMISSIONS } from '@inventory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

const role = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  code: null,
  name: 'مشرف جرد',
  description: 'يتابع الفروقات',
  isSystem: false,
  version: 4,
  permissions: ['inventory.task.read', 'inventory.task.read_all'],
  userCount: 0,
  ...over,
});
const ADMIN = role({
  id: 'ra',
  code: 'admin',
  name: 'مدير',
  description: null,
  isSystem: true,
  permissions: [...PERMISSIONS],
  userCount: 1,
});
const MANAGER = [
  'identity.role.read',
  'identity.role.create',
  'identity.role.update',
  'identity.role.delete',
  'inventory.task.read',
  'inventory.task.read_all',
  'inventory.item.read',
  'inventory.item.update',
];
const session = (
  permissions: string[],
  roles: unknown[] = [role(), ADMIN],
  extra: Record<string, Handler> = {},
) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    'GET /roles': () => ok(roles),
    ...extra,
  });
const group = (name: string) => screen.getByRole('group', { name });
const box = (resource: string, action: string) =>
  within(group(resource)).getByRole('checkbox', { name: action });

describe('roles list', () => {
  it('lists roles with counts and marks system roles; the nav item follows the permission', async () => {
    session(MANAGER);
    await renderApp('/roles');
    const row = (await screen.findByRole('link', { name: 'مشرف جرد' })).closest('tr')!;
    expect(within(row).getByText('2')).toBeInTheDocument();
    const adminRow = screen.getByRole('link', { name: 'مدير' }).closest('tr')!;
    expect(within(adminRow).getByText('دور نظام')).toBeInTheDocument();
    expect(within(adminRow).getByText(String(PERMISSIONS.length))).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'الأدوار' }).length).toBeGreaterThan(0);
  });

  it('hides the add button without the create permission', async () => {
    session(['identity.role.read']);
    await renderApp('/roles');
    await screen.findByRole('link', { name: 'مشرف جرد' });
    expect(screen.queryByRole('button', { name: 'دور جديد' })).not.toBeInTheDocument();
  });

  it('hides the nav item without identity.role.read', async () => {
    session(['inventory.item.read']);
    await renderApp('/');
    await screen.findByRole('link', { name: 'الأصناف' });
    expect(screen.queryByRole('link', { name: 'الأدوار' })).not.toBeInTheDocument();
  });

  it('creates a role without permissions, then opens its editor', async () => {
    const created = role({ id: 'r9', name: 'جديد', description: null, permissions: [] });
    let made = false;
    const server = session(MANAGER, [], {
      'GET /roles': () => ok(made ? [created] : []),
      'POST /roles': () => {
        made = true;
        return { status: 201, body: { data: created, meta: {} } };
      },
    });
    await renderApp('/roles');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'دور جديد' }));
    const dialog = await screen.findByRole('dialog', { name: 'دور جديد' });
    await u.click(within(dialog).getByRole('button', { name: 'إنشاء' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('تحقق من اسم الدور');
    await u.type(within(dialog).getByLabelText(/اسم الدور/), ' جديد ');
    await u.click(within(dialog).getByRole('button', { name: 'إنشاء' }));
    expect(await screen.findByRole('heading', { name: 'جديد' })).toBeInTheDocument();
    expect(server.calls.find((c) => c.key === 'POST /roles')?.body).toEqual({
      name: 'جديد',
      permissions: [],
    });
  });

  it('maps a duplicate name to a clear message', async () => {
    session(MANAGER, [role()], { 'POST /roles': () => fail(409, 'ROLE_NAME_TAKEN') });
    await renderApp('/roles');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'دور جديد' }));
    const dialog = await screen.findByRole('dialog', { name: 'دور جديد' });
    await u.type(within(dialog).getByLabelText(/اسم الدور/), 'مشرف جرد');
    await u.click(within(dialog).getByRole('button', { name: 'إنشاء' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('يوجد دور بهذا الاسم');
  });

  it('has no accessibility violations', async () => {
    session(MANAGER);
    const { container } = await renderApp('/roles');
    await screen.findByRole('link', { name: 'مشرف جرد' });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('role editor', () => {
  it('shows the granted permissions grouped by module and resource', async () => {
    session(MANAGER);
    await renderApp('/roles/r1');
    await screen.findByRole('heading', { name: 'مشرف جرد' });
    expect(screen.getByText('2 من ' + PERMISSIONS.length)).toBeInTheDocument();
    expect(box('مهام الجرد', 'عرض كل المهام')).toBeChecked();
    expect(box('مهام الجرد', 'إغلاق')).not.toBeChecked();
    expect(screen.getByRole('heading', { name: 'الجرد' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'الهوية والصلاحيات' })).toBeInTheDocument();
  });

  it('a system role is read-only: every box disabled, no save, no delete', async () => {
    session(MANAGER);
    await renderApp('/roles/ra');
    await screen.findByText(/دور نظام: يملك كل الصلاحيات/);
    for (const c of screen.getAllByRole('checkbox')) {
      expect(c).toBeChecked();
      expect(c).toBeDisabled();
    }
    expect(screen.queryByRole('button', { name: 'حفظ التغييرات' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'حذف الدور' })).not.toBeInTheDocument();
  });

  it('without role.update the permissions are shown read-only with a note', async () => {
    session(['identity.role.read', 'inventory.task.read']);
    await renderApp('/roles/r1');
    await screen.findByText(/تعدّل الأدوار|تعديلها يحتاج صلاحية/);
    expect(box('مهام الجرد', 'عرض كل المهام')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'حفظ التغييرات' })).not.toBeInTheDocument();
  });

  it('saves with the version, the catalog-ordered permissions and a null empty description', async () => {
    const server = session(MANAGER, [role({ description: null })], {
      'PATCH /roles/r1': () => ok(role()),
    });
    await renderApp('/roles/r1');
    const u = userEvent.setup();
    await screen.findByRole('heading', { name: 'مشرف جرد' });
    const save = screen.getByRole('button', { name: 'حفظ التغييرات' });
    expect(save).toBeDisabled();
    await u.click(box('الأصناف', 'عرض'));
    await u.click(box('مهام الجرد', 'عرض كل المهام'));
    expect(save).toBeEnabled();
    await u.click(save);
    expect(await screen.findByText('حُفظ الدور.')).toBeInTheDocument();
    expect(server.calls.find((c) => c.key === 'PATCH /roles/r1')?.body).toEqual({
      version: 4,
      name: 'مشرف جرد',
      description: null,
      permissions: ['inventory.item.read', 'inventory.task.read'],
    });
  });

  it('sends permissions in catalog order regardless of the click order', async () => {
    const server = session(MANAGER, [role({ permissions: ['inventory.item.read'] })], {
      'PATCH /roles/r1': () => ok(role()),
    });
    await renderApp('/roles/r1');
    const u = userEvent.setup();
    await screen.findByRole('heading', { name: 'مشرف جرد' });
    await u.click(box('مهام الجرد', 'عرض'));
    await u.click(screen.getByRole('button', { name: 'حفظ التغييرات' }));
    await waitFor(() => expect(server.calls.some((c) => c.key === 'PATCH /roles/r1')).toBe(true));
    expect(
      (server.calls.find((c) => c.key === 'PATCH /roles/r1')?.body as { permissions: string[] })
        .permissions,
    ).toEqual(['inventory.item.read', 'inventory.task.read']);
  });

  it('a role held by users asks for confirmation showing the impact before saving', async () => {
    const server = session(MANAGER, [role({ userCount: 3 })], {
      'PATCH /roles/r1': () => ok(role()),
    });
    await renderApp('/roles/r1');
    const u = userEvent.setup();
    await screen.findByRole('heading', { name: 'مشرف جرد' });
    await u.click(box('الأصناف', 'عرض'));
    await u.click(box('مهام الجرد', 'عرض كل المهام'));
    await u.click(screen.getByRole('button', { name: 'حفظ التغييرات' }));
    const dialog = await screen.findByRole('dialog', { name: 'تأكيد تغيير الصلاحيات' });
    expect(dialog).toHaveTextContent('سيتأثر 3 مستخدم');
    expect(dialog).toHaveTextContent('تُضاف 1 صلاحية وتُسحب 1');
    expect(server.calls.some((c) => c.key === 'PATCH /roles/r1')).toBe(false);
    await u.click(within(dialog).getByRole('button', { name: 'تأكيد وحفظ' }));
    await waitFor(() => expect(server.calls.some((c) => c.key === 'PATCH /roles/r1')).toBe(true));
  });

  it('renaming only (no permission change) saves without the impact dialog even with users', async () => {
    const server = session(MANAGER, [role({ userCount: 3 })], {
      'PATCH /roles/r1': () => ok(role()),
    });
    await renderApp('/roles/r1');
    const u = userEvent.setup();
    const name = await screen.findByLabelText('اسم الدور');
    await u.clear(name);
    await u.type(name, 'اسم آخر');
    await u.click(screen.getByRole('button', { name: 'حفظ التغييرات' }));
    await waitFor(() => expect(server.calls.some((c) => c.key === 'PATCH /roles/r1')).toBe(true));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cannot grant what the user does not hold, including via "select all"', async () => {
    const server = session(MANAGER, [role({ permissions: [] })], {
      'PATCH /roles/r1': () => ok(role()),
    });
    await renderApp('/roles/r1');
    const u = userEvent.setup();
    await screen.findByRole('heading', { name: 'مشرف جرد' });
    expect(box('مهام الجرد', 'إغلاق')).toBeDisabled();
    await u.click(screen.getByRole('button', { name: /تحديد الكل — الجرد/ }));
    expect(box('مهام الجرد', 'عرض')).toBeChecked();
    expect(box('مهام الجرد', 'إغلاق')).not.toBeChecked();
    await u.click(screen.getByRole('button', { name: 'حفظ التغييرات' }));
    await waitFor(() => expect(server.calls.some((c) => c.key === 'PATCH /roles/r1')).toBe(true));
    const sent = server.calls.find((c) => c.key === 'PATCH /roles/r1')?.body as {
      permissions: string[];
    };
    expect(sent.permissions.sort()).toEqual(
      [
        'inventory.item.read',
        'inventory.item.update',
        'inventory.task.read',
        'inventory.task.read_all',
      ].sort(),
    );
  });

  it('warns when a resource has actions but not view', async () => {
    session(MANAGER, [role({ permissions: ['inventory.item.update'] })]);
    await renderApp('/roles/r1');
    expect(await screen.findByText(/دون «عرض»/)).toHaveTextContent('الأصناف');
  });

  it('refuses deleting a role that has users', async () => {
    session(MANAGER, [role({ userCount: 2 }), role({ id: 'r2', name: 'فارغ' })], {
      'DELETE /roles/r2': () => ok({ deleted: true }),
    });
    await renderApp('/roles/r1');
    expect(await screen.findByRole('button', { name: 'حذف الدور' })).toBeDisabled();
    expect(screen.getByText(/مسنَد إلى 2 مستخدم/)).toBeInTheDocument();
  });

  it('deletes an unused role after confirming', async () => {
    const server = session(MANAGER, [role({ userCount: 2 }), role({ id: 'r2', name: 'فارغ' })], {
      'DELETE /roles/r2': () => ok({ deleted: true }),
    });
    await renderApp('/roles/r2');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'حذف الدور' }));
    const dialog = await screen.findByRole('dialog', { name: 'حذف الدور' });
    expect(server.calls.some((c) => c.key === 'DELETE /roles/r2')).toBe(false);
    await u.click(within(dialog).getByRole('button', { name: 'حذف الدور' }));
    await waitFor(() => expect(server.calls.some((c) => c.key === 'DELETE /roles/r2')).toBe(true));
    expect(await screen.findByRole('heading', { name: 'الأدوار والصلاحيات' })).toBeInTheDocument();
  });

  it.each([
    ['VERSION_CONFLICT', 'عدّل أحد الدور قبلك'],
    ['ROLE_NAME_TAKEN', 'يوجد دور بهذا الاسم'],
    ['PERMISSION_ESCALATION', 'لا يمكنك منح صلاحيات لا تملكها'],
    ['ROLE_IMMUTABLE', 'أدوار النظام لا تُعدَّل'],
  ])('maps %s on save to a clear message', async (code, text) => {
    session(MANAGER, [role()], { 'PATCH /roles/r1': () => fail(409, code) });
    await renderApp('/roles/r1');
    const u = userEvent.setup();
    await screen.findByRole('heading', { name: 'مشرف جرد' });
    await u.click(box('الأصناف', 'عرض'));
    await u.click(screen.getByRole('button', { name: 'حفظ التغييرات' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('an unknown role id shows a not-found message', async () => {
    session(MANAGER);
    await renderApp('/roles/zzz');
    expect(await screen.findByText('الدور غير موجود.')).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    session(MANAGER);
    const { container } = await renderApp('/roles/r1');
    await screen.findByRole('heading', { name: 'مشرف جرد' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
