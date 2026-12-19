import { screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../test/helpers';

const summary = (over: Record<string, unknown> = {}) => ({
  counts: { draft: 2, in_progress: 1, closed: 5, cancelled: 3 },
  dueToStart: 0,
  inProgress: [
    {
      id: 't1',
      taskNo: 7,
      title: 'جرد المستودع الرئيسي',
      warehouseName: 'الرئيسي',
      blindCount: false,
      balancesCount: 40,
      exportState: null,
      countedItems: 10,
      unknownPending: 0,
      scopeItemsCount: null,
    },
  ],
  ...over,
});
const session = (permissions: string[], extra: Record<string, unknown> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    ...(extra as Record<string, () => { body: unknown }>),
  });
const TASKS = ['inventory.task.read'];

describe('home dashboard', () => {
  it('shows task counts per status and the progress of running tasks', async () => {
    session(TASKS, { 'GET /tasks/summary': () => ok(summary()) });
    await renderApp('/');
    expect(await screen.findByText('جرد المستودع الرئيسي', { exact: false })).toBeInTheDocument();
    for (const n of ['2', '1', '5', '3']) expect(screen.getAllByText(n).length).toBeGreaterThan(0);
    expect(screen.getByText('عُدَّ 10 من 40 صنف (25%)')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: /جرد المستودع الرئيسي/ })).toHaveAttribute(
      'aria-valuenow',
      '25',
    );
    expect(screen.getByRole('link', { name: /#7/ })).toHaveAttribute('href', '/tasks/t1');
  });

  it('warns when drafts are past their start time, and not otherwise', async () => {
    session(TASKS, { 'GET /tasks/summary': () => ok(summary({ dueToStart: 3 })) });
    await renderApp('/');
    expect(await screen.findByText('3 مسودة حان موعد بدئها ولم تبدأ بعد')).toBeInTheDocument();
  });

  it('shows no warning when nothing is due', async () => {
    session(TASKS, { 'GET /tasks/summary': () => ok(summary()) });
    await renderApp('/');
    await screen.findByText('قيد التنفيذ الآن');
    expect(screen.queryByText(/حان موعد بدئها/)).not.toBeInTheDocument();
  });

  it('hides progress of a blind task and shows only a count when no balance exists', async () => {
    session(TASKS, {
      'GET /tasks/summary': () =>
        ok(
          summary({
            inProgress: [
              {
                id: 'b',
                taskNo: 1,
                title: 'أعمى',
                warehouseName: 'ع',
                blindCount: true,
                balancesCount: 9,
                exportState: null,
                countedItems: null,
                unknownPending: 0,
                scopeItemsCount: null,
              },
              {
                id: 'n',
                taskNo: 2,
                title: 'بلا رصيد',
                warehouseName: 'ع',
                blindCount: false,
                balancesCount: 0,
                exportState: null,
                countedItems: 4,
                unknownPending: 0,
                scopeItemsCount: null,
              },
            ],
          }),
        ),
    });
    await renderApp('/');
    expect(await screen.findByText('عدّ أعمى: التقدم مخفي عنك')).toBeInTheDocument();
    expect(screen.getByText('عُدَّ 4 صنف (لا رصيد نظري مرفوع)')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('a blind task with null balancesCount hides progress without NaN', async () => {
    session(TASKS, {
      'GET /tasks/summary': () =>
        ok(
          summary({
            inProgress: [
              {
                id: 'b',
                taskNo: 1,
                title: 'أعمى',
                warehouseName: 'ع',
                blindCount: true,
                balancesCount: null,
                exportState: null,
                countedItems: null,
                unknownPending: 0,
                scopeItemsCount: null,
              },
            ],
          }),
        ),
    });
    const { container } = await renderApp('/');
    expect(await screen.findByText('عدّ أعمى: التقدم مخفي عنك')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(container.textContent ?? '').not.toMatch(/NaN|null/);
  });

  it('shows the unknown-items count with a review link, from the list total', async () => {
    session(['inventory.pending_item.read'], {
      'GET /pending-items?status=pending&page=1&pageSize=1': () => ({
        body: { data: [], meta: { page: 1, pageSize: 1, total: 4, totalPages: 4 } },
      }),
    });
    await renderApp('/');
    expect(await screen.findByText('مواد غير معرّفة بانتظار القرار: 4')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'مراجعة' })).toBeInTheDocument();
  });

  it('shows no review link when nothing awaits a decision', async () => {
    session(['inventory.pending_item.read'], {
      'GET /pending-items?status=pending&page=1&pageSize=1': () => ({
        body: { data: [], meta: { page: 1, pageSize: 1, total: 0, totalPages: 0 } },
      }),
    });
    await renderApp('/');
    expect(await screen.findByText('مواد غير معرّفة بانتظار القرار: 0')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'مراجعة' })).not.toBeInTheDocument();
  });

  it('caps progress at 100% when more items were counted than the theoretical list', async () => {
    session(TASKS, {
      'GET /tasks/summary': () =>
        ok(
          summary({
            inProgress: [
              {
                id: 'x',
                taskNo: 3,
                title: 'زائد',
                warehouseName: 'ع',
                blindCount: false,
                balancesCount: 40,
                exportState: null,
                countedItems: 50,
                unknownPending: 0,
                scopeItemsCount: null,
              },
            ],
          }),
        ),
    });
    await renderApp('/');
    expect(await screen.findByText('عُدَّ 50 من 40 صنف (100%)')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  });

  it('shows nothing for unknown items when their count cannot be loaded', async () => {
    session(['inventory.pending_item.read'], {
      'GET /pending-items?status=pending&page=1&pageSize=1': () => fail(500, 'INTERNAL'),
    });
    await renderApp('/');
    await screen.findByText('مرحباً، مدير تجريبي');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/بانتظار القرار/)).not.toBeInTheDocument();
  });

  it('shows no task or pending cards without their permissions', async () => {
    const server = session(['inventory.item.read']);
    await renderApp('/');
    await screen.findByText('مرحباً، مدير تجريبي');
    expect(screen.queryByText('مهام الجرد', { selector: 'h2' })).not.toBeInTheDocument();
    expect(server.calls.some((c) => c.key.includes('/tasks/summary'))).toBe(false);
    expect(server.calls.some((c) => c.key.includes('/pending-items'))).toBe(false);
  });

  it('shows an error when the summary fails', async () => {
    session(TASKS, { 'GET /tasks/summary': () => fail(500, 'INTERNAL') });
    await renderApp('/');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    session([...TASKS, 'inventory.pending_item.read'], {
      'GET /tasks/summary': () => ok(summary({ dueToStart: 1 })),
      'GET /pending-items?status=pending&page=1&pageSize=1': () => ({
        body: { data: [], meta: { page: 1, pageSize: 1, total: 2, totalPages: 2 } },
      }),
    });
    const { container } = await renderApp('/');
    await screen.findByText('مواد غير معرّفة بانتظار القرار: 2');
    expect(await axe(container)).toHaveNoViolations();
  });
});
