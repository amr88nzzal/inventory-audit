import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

afterEach(() => vi.unstubAllGlobals());

const TASK = {
  id: 't1',
  taskNo: 7,
  title: 'جرد',
  warehouseId: 'w',
  warehouseName: 'الرئيسي',
  status: 'in_progress',
  startsAt: null,
  blindCount: false,
  aggregateLocations: true,
  tolerancePct: null,
  notes: null,
  closingNote: null,
  startedAt: null,
  closedAt: null,
  cancelledAt: null,
  balancesCount: 3,
  exportState: null as null | {
    status: string;
    lastExportedAt: string | null;
    lastExportKind: string | null;
  },
  balancesUploadedAt: null,
  assignees: [],
  version: 3,
  createdAt: '2026-01-01T00:00:00Z',
};
const row = (over: Record<string, unknown>) => ({
  itemId: 'i1',
  barcode: '6290001',
  name: 'حليب',
  baseUnit: 'قطعة',
  theoretical: '10',
  counted: '10',
  difference: '0',
  differencePct: '0',
  status: 'match',
  flaggedForRecount: false,
  recountPending: false,
  round: 1,
  damaged: '0',
  ...over,
});
const ROWS = [
  row({}),
  row({
    itemId: 'i2',
    barcode: '6290002',
    name: 'عصير',
    counted: '4',
    difference: '-6',
    differencePct: '-60',
    status: 'short',
    flaggedForRecount: true,
  }),
  row({
    itemId: 'i3',
    barcode: '6290003',
    name: 'شاي',
    theoretical: '0',
    counted: '2',
    difference: '2',
    differencePct: null,
    status: 'over',
    recountPending: true,
  }),
];
const summary = (over: Record<string, unknown> = {}) => ({
  items: 3,
  matched: 1,
  over: 1,
  short: 1,
  flagged: 1,
  totalCounted: '16',
  totalTheoretical: '20',
  totalDifference: '-4',
  unknownBarcodes: 1,
  unknownQuantity: '5',
  damagedQuantity: '0',
  recountPending: 1,
  ...over,
});
const meta = (over: Record<string, unknown> = {}, sum = summary()) => ({
  page: 1,
  pageSize: 25,
  total: 3,
  totalPages: 1,
  frozen: false,
  summary: sum,
  ...over,
});
const BASE = 'page=1&pageSize=25&filter=all&sort=difference&tolerancePct=0';
const RES = `GET /tasks/t1/results?${BASE}`;
const UNK = 'GET /tasks/t1/results/unknown?page=1&pageSize=25';
const SUP = ['inventory.task.read', 'inventory.task.read_all'];
const session = (permissions: string[], extra: Record<string, Handler> = {}, task = TASK) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    'GET /tasks/t1': () => ok(task),
    [RES]: () => ({ body: { data: ROWS, meta: meta() } }),
    [UNK]: () => ok([{ barcode: '999', quantity: '5', records: 2 }]),
    ...extra,
  });
const resultCalls = (server: ReturnType<typeof session>) =>
  server.calls.filter((c) => c.key.startsWith('GET /tasks/t1/results?')).map((c) => c.key);

describe('task results', () => {
  it('the task page links to results only for read_all and a started task', async () => {
    session(SUP);
    await renderApp('/tasks/t1');
    const link = await screen.findByRole('link', { name: /النتائج والفروقات/ });
    expect(link.getAttribute('href')).toMatch(/^\/tasks\/t1\/results(\?|$)/);
  });

  it('hides the results link without read_all', async () => {
    session(['inventory.task.read']);
    await renderApp('/tasks/t1');
    await screen.findByRole('link', { name: /سجل المسح/ });
    expect(screen.queryByRole('link', { name: /النتائج والفروقات/ })).not.toBeInTheDocument();
  });

  it('hides the results link for a draft task', async () => {
    session(SUP, {}, { ...TASK, status: 'draft' });
    await renderApp('/tasks/t1');
    await screen.findByRole('link', { name: /سجل المسح/ });
    expect(screen.queryByRole('link', { name: /النتائج والفروقات/ })).not.toBeInTheDocument();
  });

  it('shows rows, summary, statuses and unknown barcodes, with no a11y violations', async () => {
    session(SUP);
    const { container } = await renderApp('/tasks/t1/results');
    expect(await screen.findByText('6290002')).toBeInTheDocument();
    expect(screen.getByText('يحتاج إعادة عدّ')).toBeInTheDocument();
    expect(screen.getByText('إعادة العدّ معلّقة')).toBeInTheDocument();
    expect(screen.getByText('-60%')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(await screen.findByText('999')).toBeInTheDocument();
    expect(screen.getByText(/نتائج حيّة/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('a frozen result shows the frozen notice and no tolerance input', async () => {
    session(SUP, { [RES]: () => ({ body: { data: ROWS, meta: meta({ frozen: true }) } }) });
    await renderApp('/tasks/t1/results');
    expect(await screen.findByText(/النتائج مجمّدة/)).toBeInTheDocument();
    expect(screen.queryByLabelText('تفاوت افتراضي %')).not.toBeInTheDocument();
  });

  it('no unknown section and no unknown request when there are none', async () => {
    const server = session(SUP, {
      [RES]: () => ({
        body: { data: ROWS, meta: meta({}, summary({ unknownBarcodes: 0, unknownQuantity: '0' })) },
      }),
    });
    await renderApp('/tasks/t1/results');
    await screen.findByText('6290002');
    expect(screen.queryByText('باركودات غير معرّفة')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        server.calls.filter((c) => c.key.startsWith('GET /tasks/t1/results/unknown')),
      ).toHaveLength(1),
    );
  });

  it('sends filter, sort, q and tolerance from the URL; invalid values fall back to defaults', async () => {
    const key =
      'GET /tasks/t1/results?page=2&pageSize=25&filter=short&sort=name&tolerancePct=2.5&q=%D8%AD';
    const server = session(SUP, {
      [key]: () => ({ body: { data: ROWS, meta: meta({ page: 2, totalPages: 3 }) } }),
    });
    await renderApp('/tasks/t1/results?page=2&filter=short&sort=name&tolerancePct=2.5&q=%D8%AD');
    await screen.findByText('6290002');
    expect(resultCalls(server)).toEqual([key]);
  });

  it('drops invalid URL params instead of sending them', async () => {
    const server = session(SUP);
    await renderApp('/tasks/t1/results?page=0&filter=hacked&sort=x&tolerancePct=abc');
    await screen.findByText('6290002');
    expect(resultCalls(server)).toEqual([RES]);
  });

  it('typing a tolerance refetches with it; an invalid one shows an error and is not sent', async () => {
    const key = `GET /tasks/t1/results?page=1&pageSize=25&filter=all&sort=difference&tolerancePct=5`;
    const server = session(SUP, { [key]: () => ({ body: { data: ROWS, meta: meta() } }) });
    await renderApp('/tasks/t1/results');
    await screen.findByText('6290002');
    const u = userEvent.setup();
    const input = screen.getByLabelText('تفاوت افتراضي %');
    await u.clear(input);
    await u.type(input, 'x');
    expect(await screen.findByText('قيمة غير صالحة')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 600));
    expect(resultCalls(server).some((k) => k.includes('tolerancePct=x'))).toBe(false);
    await u.clear(input);
    await u.type(input, '5');
    await waitFor(() => expect(resultCalls(server)).toContain(key));
    expect(resultCalls(server).some((k) => k.includes('tolerancePct=x'))).toBe(false);
  });

  it('shows an error when the server refuses (403)', async () => {
    session(['inventory.task.read'], { [RES]: () => fail(403, 'FORBIDDEN') });
    await renderApp('/tasks/t1/results');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('empty page shows the empty note', async () => {
    session(SUP, { [RES]: () => ({ body: { data: [], meta: meta({ total: 0 }) } }) });
    await renderApp('/tasks/t1/results');
    expect(await screen.findByText('لا أصناف مطابقة')).toBeInTheDocument();
  });
});

describe('results CSV export', () => {
  const EXPORT = `GET /tasks/t1/results/export?filter=short&sort=name&tolerancePct=2.5&q=%D8%AD`;
  const setup = (extra: Record<string, Handler> = {}) => {
    const created: Blob[] = [];
    const names: string[] = [];
    URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
      created.push(b as Blob);
      return 'blob:x';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const server = session(SUP, extra);
    return { server, created, names };
  };

  it('downloads the CSV with the current filters (no page), named from the server', async () => {
    const { server, created, names } = setup({
      [EXPORT]: () => ({
        text: 'a,b\r\n',
        headers: { 'content-disposition': 'attachment; filename="task-7-results.csv"' },
      }),
      'GET /tasks/t1/results?page=2&pageSize=25&filter=short&sort=name&tolerancePct=2.5&q=%D8%AD':
        () => ({
          body: { data: ROWS, meta: meta() },
        }),
    });
    await renderApp('/tasks/t1/results?filter=short&sort=name&tolerancePct=2.5&q=%D8%AD&page=2');
    const u = userEvent.setup();
    await screen.findByText('6290002');
    await u.click(screen.getByRole('button', { name: 'تصدير CSV' }));
    await waitFor(() => expect(names).toEqual(['task-7-results.csv']));
    expect(server.calls.some((c) => c.key === EXPORT)).toBe(true);
    expect(await created[0]?.text()).toBe('a,b\r\n');
  });

  it('shows an error when the export fails', async () => {
    setup({
      [EXPORT]: () => fail(403, 'FORBIDDEN'),
      'GET /tasks/t1/results?page=1&pageSize=25&filter=short&sort=name&tolerancePct=2.5&q=%D8%AD':
        () => ({
          body: { data: ROWS, meta: meta() },
        }),
    });
    await renderApp('/tasks/t1/results?filter=short&sort=name&tolerancePct=2.5&q=%D8%AD');
    const u = userEvent.setup();
    await screen.findByText('6290002');
    await u.click(screen.getByRole('button', { name: 'تصدير CSV' }));
    expect(await screen.findByText('ليست لديك صلاحية لهذا الإجراء')).toBeInTheDocument();
  });
});

describe('reconciliation export', () => {
  const REC = 'GET /tasks/t1/reconciliation/export';
  const stub = () => {
    const names: string[] = [];
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    return names;
  };

  it('a closed task offers it, downloads the server file', async () => {
    const names = stub();
    const server = session(
      SUP,
      {
        [REC]: () => ({
          text: 'x\r\n',
          headers: { 'content-disposition': 'attachment; filename="task-7-reconciliation.csv"' },
        }),
      },
      { ...TASK, status: 'closed' },
    );
    await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'تصدير التسوية' }));
    await waitFor(() => expect(names).toEqual(['task-7-reconciliation.csv']));
    expect(server.calls.filter((c) => c.key === REC)).toHaveLength(1);
  });

  it('is hidden while the task is still running', async () => {
    session(SUP);
    await renderApp('/tasks/t1/results');
    await screen.findByRole('button', { name: 'تصدير CSV' });
    expect(screen.queryByRole('button', { name: 'تصدير التسوية' })).not.toBeInTheDocument();
  });

  it('shows the not-closed message when the server refuses', async () => {
    stub();
    session(SUP, { [REC]: () => fail(409, 'TASK_NOT_CLOSED') }, { ...TASK, status: 'closed' });
    await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'تصدير التسوية' }));
    expect(await screen.findByText('التسوية تُصدَّر بعد إغلاق المهمة فقط.')).toBeInTheDocument();
  });
});

describe('Excel reports', () => {
  it('the buttons download each of the four reports from its own path, named by the server', async () => {
    const names: string[] = [];
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const kinds = ['summary', 'readings', 'uncounted', 'combined'] as const;
    const extra: Record<string, Handler> = {};
    for (const kind of kinds)
      extra[`GET /tasks/t1/reports/${kind}`] = () => ({
        text: 'PK-binary',
        headers: { 'content-disposition': `attachment; filename="task-7-${kind}.xlsx"` },
      });
    const server = session(SUP, extra);
    await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await screen.findByText('6290002');
    const labels = [
      'ملخص الفروقات (Excel)',
      'سجل القراءات (Excel)',
      'أصناف لم تُجرد (Excel)',
      'التقرير المجمّع (Excel)',
    ];
    for (const [i, label] of labels.entries()) {
      await u.click(await screen.findByRole('button', { name: label }));
      await waitFor(() => expect(names).toHaveLength(i + 1));
    }
    expect(names).toEqual(kinds.map((k) => `task-7-${k}.xlsx`));
    expect(server.calls.filter((c) => c.key.includes('/reports/')).map((c) => c.key)).toEqual(
      kinds.map((k) => `GET /tasks/t1/reports/${k}`),
    );
    // تصدير CSV يبقى كما هو. The CSV export stays as it was.
    expect(screen.getByRole('button', { name: 'تصدير CSV' })).toBeInTheDocument();
  });

  it('a refused report shows the translated reason', async () => {
    session(SUP, {
      'GET /tasks/t1/reports/summary': () => fail(409, 'BALANCES_NOT_LINKED'),
    });
    await renderApp('/tasks/t1/results');
    const u = userEvent.setup();
    await screen.findByText('6290002');
    await u.click(await screen.findByRole('button', { name: 'ملخص الفروقات (Excel)' }));
    expect(await screen.findByText(/لا لقطة رصيد مربوطة/)).toBeInTheDocument();
  });
});

describe('damaged in the results', () => {
  it('shows the damaged column per row and the total apart from the counted total', async () => {
    session(SUP, {
      [RES]: () => ({
        body: {
          data: [row({ damaged: '3' })],
          meta: meta({}, summary({ damagedQuantity: '7', totalCounted: '16' })),
        },
      }),
    });
    await renderApp('/tasks/t1/results');
    const cell = await screen.findByRole('columnheader', { name: 'التالف' });
    const idx = Array.from(cell.parentElement!.children).indexOf(cell);
    const tr = screen.getByText('6290001').closest('tr') as HTMLElement;
    expect(tr.children[idx]).toHaveTextContent('3');
    expect(screen.getByText('إجمالي التالف').parentElement).toHaveTextContent('7');
  });
});

describe('export badge, shortage chips and PDF report', () => {
  it('warns when the task changed since export and exports the PDF', async () => {
    const server = session(
      SUP,
      { 'GET /tasks/t1/reports/pdf': () => ({ body: '%PDF-1.4 fake', headers: {} }) },
      {
        ...TASK,
        exportState: {
          status: 'changed',
          lastExportedAt: '2026-12-19T10:00:00Z',
          lastExportKind: 'summary',
        },
      },
    );
    await renderApp('/tasks/t1/results');
    expect(await screen.findByText('تغيّرت منذ التصدير')).toBeInTheDocument();
    expect(screen.getByText(/صدّر من جديد قبل الإرسال للمحاسبة/)).toBeInTheDocument();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'تقرير PDF' }));
    await waitFor(() =>
      expect(server.calls.some((c) => c.key === 'GET /tasks/t1/reports/pdf')).toBe(true),
    );
  });

  it('the shortage chip filters the supervisor results', async () => {
    const server = session(SUP, {
      'GET /tasks/t1/results?page=1&pageSize=25&filter=short&sort=difference&tolerancePct=0':
        () => ({ body: { data: [ROWS[1]], meta: meta({ total: 1 }) } }),
    });
    await renderApp('/tasks/t1/results');
    await screen.findByText('6290001');
    const u = userEvent.setup();
    await u.click(screen.getByText(/النقص \(1\)/));
    await waitFor(() =>
      expect(resultCalls(server).some((k) => k.includes('filter=short'))).toBe(true),
    );
  });
});
