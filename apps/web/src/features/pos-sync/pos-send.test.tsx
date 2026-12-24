import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

afterEach(() => vi.unstubAllGlobals());

const TASK = {
  id: 't1',
  taskNo: 7,
  title: 'جرد',
  warehouseId: 'w',
  warehouseName: 'الرئيسي',
  status: 'closed',
  startsAt: null,
  blindCount: false,
  aggregateLocations: true,
  tolerancePct: null,
  notes: null,
  closingNote: null,
  startedAt: null,
  closedAt: '2026-12-24T00:00:00Z',
  cancelledAt: null,
  balancesCount: 3,
  exportState: null,
  balancesUploadedAt: null,
  assignees: [],
  version: 3,
  createdAt: '2026-01-01T00:00:00Z',
};
const summary = {
  items: 0,
  matched: 0,
  over: 0,
  short: 0,
  flagged: 0,
  totalCounted: '0',
  totalTheoretical: '0',
  totalDifference: '0',
  unknownBarcodes: 0,
  unknownQuantity: '0',
  damagedQuantity: '3',
  recountPending: 0,
};
const meta = { page: 1, pageSize: 25, total: 0, totalPages: 1, frozen: true, summary };
const view = (over: Record<string, unknown> = {}) => ({
  available: true,
  status: null,
  documentNumber: null,
  sentAt: null,
  sentBy: null,
  items: 0,
  skipped: [],
  ...over,
});
const SEE = ['inventory.task.read', 'inventory.task.read_all'];
const COUNTS = '/pos-sync/tasks/t1/counts';
const session = (extra: Record<string, Handler>, permissions = [...SEE, 'inventory.pos.sync']) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    'GET /tasks/t1': () => ok(TASK),
    'GET /tasks/t1/results?page=1&pageSize=25&filter=all&sort=difference&tolerancePct=0': () => ({
      body: { data: [], meta },
    }),
    'GET /tasks/t1/results/unknown?page=1&pageSize=25': () => ok([]),
    ...extra,
  });

describe('sending closed-task results to the POS', () => {
  it('sends after a confirmation that explains damaged goods, then shows the state', async () => {
    const server = session({
      [`GET ${COUNTS}`]: () => ok(view()),
      [`POST ${COUNTS}`]: () =>
        ok(
          view({
            status: 'open',
            items: 12,
            sentAt: '2026-12-24T01:00:00Z',
            sentBy: 'سارة',
            skipped: ['شاي'],
          }),
        ),
    });
    const { container } = await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'إرسال إلى نقطة البيع' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('الكمية التالفة (3)');
    expect(server.calls.some((c) => c.key === `POST ${COUNTS}`)).toBe(false);
    await u.click(within(dialog).getByRole('button', { name: 'إرسال إلى نقطة البيع' }));
    expect(await screen.findByText('بانتظار المراجعة في نقطة البيع')).toBeInTheDocument();
    expect(screen.getByText('شاي')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /رسال/ })).not.toBeInTheDocument();
    expect((await axe(container)).violations).toEqual([]);
  });

  it('shows the POS message on failure and offers a safe retry', async () => {
    let status: string | null = null;
    session({
      [`GET ${COUNTS}`]: () => ok(view({ status })),
      [`POST ${COUNTS}`]: () => {
        status = 'pending';
        return {
          status: 502,
          body: {
            error: { code: 'POS_UNREACHABLE', status: 502, message: 'تعذّر الوصول إلى نقطة البيع' },
          },
        };
      },
    });
    await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'إرسال إلى نقطة البيع' }));
    const dialog = await screen.findByRole('dialog');
    await u.click(within(dialog).getByRole('button', { name: 'إرسال إلى نقطة البيع' }));
    expect(await screen.findByText('تعذّر الوصول إلى نقطة البيع')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'إعادة الإرسال' })).toBeInTheDocument();
  });

  it('is hidden when the warehouse is not linked, and never asked for without the permission', async () => {
    session({ [`GET ${COUNTS}`]: () => ok(view({ available: false })) });
    const first = await renderApp('/tasks/t1/results');
    expect(await screen.findByText('إجمالي المعدود')).toBeInTheDocument();
    expect(screen.queryByText('إرسال النتائج إلى نقطة البيع')).not.toBeInTheDocument();
    first.unmount();

    const server = session({}, SEE);
    await renderApp('/tasks/t1/results');
    expect(await screen.findByText('إجمالي المعدود')).toBeInTheDocument();
    expect(server.calls.some((c) => c.key.includes(COUNTS))).toBe(false);
  });
});
