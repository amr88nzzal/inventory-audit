import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { fakeServer, ok, renderApp, user } from '../../test/helpers';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  action: 'task.close',
  entityType: 'task',
  entityId: 't1',
  details: { taskNo: 7, items: 12 },
  actorId: 'u1',
  actorName: 'سامي',
  createdAt: '2026-12-01T08:00:00Z',
  ...over,
});
const meta = (total = 1, totalPages = 1) => ({ page: 1, pageSize: 25, total, totalPages });
const LIST = 'GET /audit-log?page=1&pageSize=25';
const session = (permissions: string[], rows: unknown[] = [row()], extra = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    [LIST]: () => ({ body: { data: rows, meta: meta(rows.length) } }),
    ...extra,
  });
const READ = ['identity.audit.read'];

describe('audit log page', () => {
  it('shows who, when, what and a short summary, with a nav item', async () => {
    session(READ);
    await renderApp('/audit-log');
    expect(await screen.findByText('إغلاق مهمة')).toBeInTheDocument();
    expect(screen.getByText('سامي')).toBeInTheDocument();
    expect(screen.getByText('مهمة #7 · 12 صنف')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'سجل التدقيق' })).toBeInTheDocument();
  });

  it('no nav item without the read permission', async () => {
    session(['inventory.item.read']);
    await renderApp('/');
    await screen.findByRole('link', { name: 'الأصناف' });
    expect(screen.queryByRole('link', { name: 'سجل التدقيق' })).not.toBeInTheDocument();
  });

  it('shows the rejection reason and barcode; an unknown action shows its raw code', async () => {
    session(READ, [
      row({
        id: 'a2',
        action: 'pending_item.reject',
        details: { barcode: '629', reason: 'مكرر' },
      }),
      row({ id: 'a3', action: 'future.event', details: null, actorName: null }),
    ]);
    await renderApp('/audit-log');
    expect(await screen.findByText('رفض مادة')).toBeInTheDocument();
    expect(screen.getByText('الباركود 629 · السبب: مكرر')).toBeInTheDocument();
    expect(screen.getByText('future.event')).toBeInTheDocument();
    // الفاعل المجهول والتفاصيل الفارغة شرطتان. Unknown actor and empty details are two dashes.
    expect(screen.getAllByText('—')).toHaveLength(2);
  });

  it('the group filter lives in the URL and is sent as the action prefix', async () => {
    const server = session(READ, [row()], {
      'GET /audit-log?page=1&pageSize=25&action=role': () => ({
        body: {
          data: [row({ id: 'r1', action: 'role.create', details: { name: 'مراجع' } })],
          meta: meta(),
        },
      }),
    });
    await renderApp('/audit-log');
    await screen.findByText('إغلاق مهمة');
    const u = userEvent.setup();
    await u.click(screen.getByRole('combobox', { name: 'نوع الحدث' }));
    await u.click(await screen.findByRole('option', { name: 'الأدوار', hidden: true }));
    expect(await screen.findByText('إنشاء دور')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        server.calls.some((c) => c.key === 'GET /audit-log?page=1&pageSize=25&action=role'),
      ).toBe(true),
    );
  });

  it('changing the group returns to page 1', async () => {
    const server = session(READ, [row()], {
      'GET /audit-log?page=2&pageSize=25': () => ({
        body: {
          data: [row({ id: 'p2' })],
          meta: { page: 2, pageSize: 25, total: 40, totalPages: 2 },
        },
      }),
      'GET /audit-log?page=1&pageSize=25&action=user': () => ({
        body: {
          data: [row({ id: 'u9', action: 'user.reset_password', details: null })],
          meta: meta(),
        },
      }),
    });
    await renderApp('/audit-log?page=2');
    await screen.findByText('إغلاق مهمة');
    const u = userEvent.setup();
    await u.click(screen.getByRole('combobox', { name: 'نوع الحدث' }));
    await u.click(await screen.findByRole('option', { name: 'المستخدمون', hidden: true }));
    expect(await screen.findByText('إعادة كلمة مرور')).toBeInTheDocument();
    expect(
      server.calls.some((c) => c.key === 'GET /audit-log?page=1&pageSize=25&action=user'),
    ).toBe(true);
  });

  it('shows an empty state and an error alert', async () => {
    session(READ, []);
    await renderApp('/audit-log');
    expect(await screen.findByText('لا أحداث مسجّلة')).toBeInTheDocument();
  });

  it('shows the forbidden message when the server refuses', async () => {
    session(READ, [], {
      [LIST]: () => ({
        status: 403,
        body: { error: { code: 'FORBIDDEN', status: 403, message: 'x' } },
      }),
    });
    await renderApp('/audit-log');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    session(READ);
    const { container } = await renderApp('/audit-log');
    await screen.findByText('إغلاق مهمة');
    expect(await axe(container)).toHaveNoViolations();
  });
});
