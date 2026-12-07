import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import {
  csvTitle,
  loadResultsCsv,
  loadTaskReport,
  reportErrorMessage,
  rowLine,
  summaryLines,
} from './task-report';
import type { ReportRowLite, ReportSummary } from './task-report';

const summary = (o: Partial<ReportSummary> = {}): ReportSummary => ({
  items: 10,
  matched: 6,
  over: 2,
  short: 2,
  flagged: 1,
  totalCounted: '100',
  totalTheoretical: '98',
  totalDifference: '2',
  unknownBarcodes: 0,
  damagedQuantity: '0',
  recountPending: 0,
  ...o,
});
const row = (o: Partial<ReportRowLite> = {}): ReportRowLite => ({
  itemId: 'i',
  barcode: '629',
  name: 'حليب',
  baseUnit: 'حبة',
  counted: '12',
  theoretical: '10',
  difference: '2',
  status: 'over',
  flaggedForRecount: false,
  ...o,
});

describe('loadTaskReport', () => {
  it('reads the results with the summary from meta and drops matching rows', async () => {
    const getPage = vi.fn().mockResolvedValue({
      data: [
        row(),
        row({ status: 'match', difference: '0' }),
        row({ status: 'short', difference: '-3' }),
      ],
      meta: { frozen: true, summary: summary() },
    });
    const r = await loadTaskReport({ getPage, getText: vi.fn() }, 'a/b');
    expect(getPage).toHaveBeenCalledWith(
      '/tasks/a%2Fb/results?page=1&pageSize=100&sort=difference&filter=all',
    );
    expect(r.frozen).toBe(true);
    expect(r.rows.map((x) => x.status)).toEqual(['over', 'short']);
    expect(r.summary.items).toBe(10);
  });
  it('caps the list at 20 rows', async () => {
    const data = Array.from({ length: 30 }, (_, i) => row({ itemId: `i${i}` }));
    const r = await loadTaskReport(
      {
        getPage: vi.fn().mockResolvedValue({ data, meta: { summary: summary() } }),
        getText: vi.fn(),
      },
      't',
    );
    expect(r.rows).toHaveLength(20);
    expect(r.frozen).toBe(false);
  });
  it('a reply without a summary is an error, not an empty report', async () => {
    await expect(
      loadTaskReport(
        { getPage: vi.fn().mockResolvedValue({ data: [], meta: {} }), getText: vi.fn() },
        't',
      ),
    ).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });
});

describe('summaryLines', () => {
  it('always shows the six core lines, with the flagged line red only when there are some', () => {
    const l = summaryLines(summary());
    expect(l.map((x) => x.label)).toEqual([
      'أصناف في التقرير',
      'مطابق',
      'زيادة',
      'نقص',
      'معلَّم لإعادة العدّ',
      'الفرق الإجمالي',
    ]);
    expect(l.find((x) => x.label === 'معلَّم لإعادة العدّ')?.tone).toBe('error');
    expect(
      summaryLines(summary({ flagged: 0 })).find((x) => x.label === 'معلَّم لإعادة العدّ')?.tone,
    ).toBe('idle');
  });
  it('adds unknown, damaged and pending-recount lines only when non-zero', () => {
    const l = summaryLines(
      summary({ unknownBarcodes: 2, damagedQuantity: '4', recountPending: 1 }),
    );
    expect(l.slice(6)).toEqual([
      { label: 'باركودات غير معرّفة', value: '2', tone: 'error' },
      { label: 'كمية تالفة', value: '4', tone: 'warning' },
      { label: 'إعادة عدّ معلّقة', value: '1', tone: 'warning' },
    ]);
    expect(summaryLines(summary())).toHaveLength(6);
  });
});

describe('rowLine', () => {
  it('signs a positive difference and keeps a negative one, and marks recounts', () => {
    expect(rowLine(row()).detail).toBe('629 · معدود 12 / نظري 10 حبة · الفرق +2');
    expect(rowLine(row({ difference: '-3', flaggedForRecount: true })).detail).toBe(
      '629 · معدود 12 / نظري 10 حبة · الفرق -3 · إعادة عدّ',
    );
  });
  it('falls back to the barcode when the name is empty', () => {
    expect(rowLine(row({ name: '' })).title).toBe('629');
  });
});

describe('errors and csv', () => {
  it('explains the permission and network failures in Arabic', () => {
    expect(reportErrorMessage(new ApiError(403, 'FORBIDDEN', ''))).toBe(
      'لا تملك صلاحية عرض تقرير المهمة',
    );
    expect(reportErrorMessage(new ApiError(null, 'NETWORK', ''))).toBe(
      'لا اتصال بالخادم، حاول مرة أخرى',
    );
    expect(reportErrorMessage(new ApiError(500, 'X', ''))).toBe('تعذّر تحميل التقرير (X)');
    expect(reportErrorMessage(new Error('x'))).toBe('تعذّر تحميل التقرير');
  });
  it('downloads the csv from the export path and titles it by task number', async () => {
    const getText = vi.fn().mockResolvedValue('a,b');
    expect(await loadResultsCsv({ getPage: vi.fn(), getText }, 't 1')).toBe('a,b');
    expect(getText).toHaveBeenCalledWith('/tasks/t%201/results/export');
    expect(csvTitle(7)).toBe('task-7-results.csv');
  });
});
