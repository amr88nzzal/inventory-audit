import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import {
  ShareUnavailableError,
  downloadReport,
  reportFile,
  reportPath,
  shareErrorMessage,
  shareReport,
} from './report-share';
import type { ReportShareDeps } from './report-share';

const deps = (o: Partial<ReportShareDeps> = {}): ReportShareDeps => ({
  download: vi.fn(async () => 'a,b\n1,2'),
  writeFile: vi.fn(async (name: string) => `file:///cache/${name}`),
  isAvailable: vi.fn(async () => true),
  shareFile: vi.fn(async () => undefined),
  shareText: vi.fn(async () => undefined),
  ...o,
});

describe('reportFile and reportPath', () => {
  it('names and types the csv and pdf files by task number', () => {
    expect(reportFile(7, 'csv')).toMatchObject({
      name: 'task-7-results.csv',
      mimeType: 'text/csv',
    });
    expect(reportFile(7, 'pdf')).toMatchObject({
      name: 'task-7-report.pdf',
      mimeType: 'application/pdf',
      uti: 'com.adobe.pdf',
    });
  });
  it('csv comes from the export path and pdf from the reports path, id encoded', () => {
    expect(reportPath('t 1', 'csv')).toBe('/tasks/t%201/results/export');
    expect(reportPath('t 1', 'pdf')).toBe('/tasks/t%201/reports/pdf');
  });
});

describe('downloadReport', () => {
  it('downloads csv as text and pdf as bytes with its Accept type', async () => {
    const getText = vi.fn(async () => 'a,b');
    const getBytes = vi.fn(async () => new Uint8Array([37, 80, 68, 70]));
    expect(await downloadReport({ getText, getBytes }, 't', 'csv')).toBe('a,b');
    expect(getText).toHaveBeenCalledWith('/tasks/t/results/export');
    expect(await downloadReport({ getText, getBytes }, 't', 'pdf')).toEqual(
      new Uint8Array([37, 80, 68, 70]),
    );
    expect(getBytes).toHaveBeenCalledWith('/tasks/t/reports/pdf', 'application/pdf');
  });
});

describe('shareReport', () => {
  it('writes the csv to a cache file and shares that file, not text', async () => {
    const d = deps();
    expect(await shareReport(d, { taskNo: 7 }, 'csv')).toBe('file');
    expect(d.writeFile).toHaveBeenCalledWith('task-7-results.csv', 'a,b\n1,2');
    expect(d.shareFile).toHaveBeenCalledWith(
      'file:///cache/task-7-results.csv',
      expect.objectContaining({ mimeType: 'text/csv' }),
    );
    expect(d.shareText).not.toHaveBeenCalled();
  });

  it('shares the pdf bytes untouched as a pdf file', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 45]);
    const d = deps({ download: vi.fn(async () => bytes) });
    expect(await shareReport(d, { taskNo: 3 }, 'pdf')).toBe('file');
    expect(d.writeFile).toHaveBeenCalledWith('task-3-report.pdf', bytes);
    expect(d.shareFile).toHaveBeenCalledWith(
      'file:///cache/task-3-report.pdf',
      expect.objectContaining({ mimeType: 'application/pdf' }),
    );
  });

  it('without native sharing the csv still shares as text, as before', async () => {
    const d = deps({ isAvailable: vi.fn(async () => false) });
    expect(await shareReport(d, { taskNo: 7 }, 'csv')).toBe('text');
    expect(d.shareText).toHaveBeenCalledWith('task-7-results.csv', 'a,b\n1,2');
    expect(d.writeFile).not.toHaveBeenCalled();
  });

  it('a throwing availability check counts as unavailable, not as a crash', async () => {
    const d = deps({
      isAvailable: vi.fn(async () => {
        throw new Error('no native module');
      }),
    });
    expect(await shareReport(d, { taskNo: 7 }, 'csv')).toBe('text');
  });

  it('without native sharing pdf fails before downloading, never as text', async () => {
    const d = deps({ isAvailable: vi.fn(async () => false) });
    await expect(shareReport(d, { taskNo: 7 }, 'pdf')).rejects.toBeInstanceOf(
      ShareUnavailableError,
    );
    expect(d.download).not.toHaveBeenCalled();
    expect(d.shareText).not.toHaveBeenCalled();
  });

  it('a failed file write falls back to text for csv and propagates for pdf', async () => {
    const badWrite = vi.fn(async () => {
      throw new Error('disk');
    });
    const csv = deps({ writeFile: badWrite });
    expect(await shareReport(csv, { taskNo: 7 }, 'csv')).toBe('text');
    expect(csv.shareText).toHaveBeenCalled();
    const pdf = deps({
      writeFile: badWrite,
      download: vi.fn(async () => new Uint8Array([1])),
    });
    await expect(shareReport(pdf, { taskNo: 7 }, 'pdf')).rejects.toThrow('disk');
    expect(pdf.shareText).not.toHaveBeenCalled();
  });

  it('an empty report is an error, never a shared empty file', async () => {
    const csv = deps({ download: vi.fn(async () => '  \n') });
    await expect(shareReport(csv, { taskNo: 7 }, 'csv')).rejects.toMatchObject({
      code: 'BAD_RESPONSE',
    });
    expect(csv.shareFile).not.toHaveBeenCalled();
    const pdf = deps({ download: vi.fn(async () => new Uint8Array()) });
    await expect(shareReport(pdf, { taskNo: 7 }, 'pdf')).rejects.toMatchObject({
      code: 'BAD_RESPONSE',
    });
  });

  it('a download failure (forbidden, offline) propagates and shares nothing', async () => {
    const d = deps({
      download: vi.fn(async () => {
        throw new ApiError(403, 'FORBIDDEN', '');
      }),
    });
    await expect(shareReport(d, { taskNo: 7 }, 'csv')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(d.writeFile).not.toHaveBeenCalled();
    expect(d.shareText).not.toHaveBeenCalled();
  });
});

describe('shareErrorMessage', () => {
  it('explains a pdf 404 as not served yet and points at csv', () => {
    expect(shareErrorMessage(new ApiError(404, 'NOT_FOUND', ''), 'pdf')).toBe(
      'تقرير PDF غير متاح بعد من الخادم، شارك CSV بدلاً منه',
    );
    expect(shareErrorMessage(new ApiError(404, 'NOT_FOUND', ''), 'csv')).toBe(
      'المهمة غير موجودة أو ليست ضمن نطاقك',
    );
  });
  it('explains unavailable native sharing and reuses report messages otherwise', () => {
    expect(shareErrorMessage(new ShareUnavailableError(), 'pdf')).toContain('غير متاحة');
    expect(shareErrorMessage(new ApiError(403, 'FORBIDDEN', ''), 'pdf')).toBe(
      'لا تملك صلاحية عرض تقرير المهمة',
    );
    expect(shareErrorMessage(new Error('x'), 'csv')).toBe('تعذّر تحميل التقرير');
  });
});
