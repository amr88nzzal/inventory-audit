import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeServer, ok, renderApp, user } from '../test/helpers';

const ALL = [
  'inventory.task.read',
  'inventory.pending_item.read',
  'inventory.item.read',
  'inventory.item.import',
  'inventory.warehouse.read',
  'inventory.pos.sync',
  'inventory.variance.configure',
  'identity.user.read',
  'identity.role.read',
  'identity.audit.read',
];

const session = (permissions: string[] = ALL) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    'GET /tasks/summary': () =>
      ok({
        counts: { draft: 0, in_progress: 3, closed: 0, cancelled: 0 },
        dueToStart: 0,
        inProgress: [],
      }),
    'GET /pending-items?status=pending&page=1&pageSize=1': () => ({
      body: { data: [], meta: { total: 7 } },
    }),
  });

const sidebar = () => screen.getByRole('navigation', { name: 'القائمة الرئيسية' });

describe('sidebar navigation', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('groups items by workflow with the guide in the footer and live counters', async () => {
    session();
    await renderApp('/');
    const nav = await screen.findByRole('navigation', { name: 'القائمة الرئيسية' });
    const text = nav.textContent ?? '';
    const order = ['العمل اليومي', 'البيانات', 'التكامل', 'الإدارة'];
    const positions = order.map((s) => text.indexOf(s));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    // ترتيب سير العمل: المهام قبل الأصناف، والاستيراد داخل البيانات، والشروحات أخيرة.
    expect(text.indexOf('مهام الجرد')).toBeLessThan(text.indexOf('الأصناف'));
    expect(text.indexOf('استيراد الأصناف')).toBeGreaterThan(text.indexOf('الأصناف'));
    expect(text.indexOf('استيراد الأصناف')).toBeLessThan(text.indexOf('المستودعات'));
    expect(text.indexOf('الشروحات')).toBeGreaterThan(text.indexOf('سجل التدقيق'));
    // عدّادات حقيقية من الخادم. Real counters from the server.
    expect(
      await within(nav).findByRole('link', { name: /مهام الجرد — 3 مهمة قيد التنفيذ/ }),
    ).toBeInTheDocument();
    expect(
      within(nav).getByRole('link', { name: /المواد غير المعرّفة — 7 مادة بانتظار القرار/ }),
    ).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'الرئيسية' })).toHaveAttribute(
      'data-active',
      'true',
    );
  });

  it('filters by search with Arabic normalization and reports no results', async () => {
    session();
    await renderApp('/');
    const nav = await screen.findByRole('navigation', { name: 'القائمة الرئيسية' });
    const u = userEvent.setup();
    await u.type(within(nav).getByLabelText('ابحث في القائمة…'), 'اصناف');
    expect(within(nav).getByRole('link', { name: 'الأصناف' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: /مهام الجرد/ })).not.toBeInTheDocument();
    await u.clear(within(nav).getByLabelText('ابحث في القائمة…'));
    await u.type(within(nav).getByLabelText('ابحث في القائمة…'), 'zzz');
    expect(within(nav).getByText('لا عناصر مطابقة')).toBeInTheDocument();
  });

  it('collapses to icons, remembers the choice, and expands back', async () => {
    session();
    await renderApp('/');
    const nav = await screen.findByRole('navigation', { name: 'القائمة الرئيسية' });
    const u = userEvent.setup();
    await u.click(within(nav).getByRole('button', { name: 'طيّ القائمة' }));
    expect(localStorage.getItem('inventory.nav-collapsed')).toBe('true');
    expect(within(nav).queryByText('العمل اليومي')).not.toBeInTheDocument();
    // العناوين مخفية بصريًا لكن الروابط مفهومة لقارئ الشاشة. Labels hidden, links still named.
    expect(within(nav).getByRole('link', { name: /مهام الجرد/ })).toBeInTheDocument();
    await u.click(within(nav).getByRole('button', { name: 'توسيع القائمة' }));
    expect(localStorage.getItem('inventory.nav-collapsed')).toBe('false');
    expect(within(nav).getByText('العمل اليومي')).toBeInTheDocument();
  });

  it('hides sections and items the user has no permission for', async () => {
    session(['inventory.task.read']);
    await renderApp('/');
    const nav = await screen.findByRole('navigation', { name: 'القائمة الرئيسية' });
    expect(within(nav).getByText('العمل اليومي')).toBeInTheDocument();
    expect(within(nav).queryByText('البيانات')).not.toBeInTheDocument();
    expect(within(nav).queryByText('الإدارة')).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'المستخدمون' })).not.toBeInTheDocument();
    // الشروحات لكل الأدوار. The guide is for every role.
    expect(within(nav).getByRole('link', { name: 'الشروحات' })).toBeInTheDocument();
    expect(sidebar()).toBe(nav);
  });
});
