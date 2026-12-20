import { CYCLE_IMPORT_HEADERS, parseItemsCsv } from '@inventory/shared';
import { describe, expect, it } from 'vitest';
import { DEMO_IMPORT_ROWS, demoImportCsv, demoImportXlsx } from './demo-files';
import { assertDemoSeedAllowed } from './demo-guard';
import { readXlsx } from './xlsx';

describe('demo import files and seed guard', () => {
  it('CSV has the 13 cycle columns and parses pack units and a true zero', () => {
    const csv = demoImportCsv();
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(
      csv
        .replace(/^\uFEFF/, '')
        .split('\r\n')[0]!
        .split(';'),
    ).toEqual([...CYCLE_IMPORT_HEADERS]);
    const parsed = parseItemsCsv(csv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toHaveLength(DEMO_IMPORT_ROWS.length);
    expect(parsed.rows[1]?.theoreticalBalance).toBe('120');
    expect(parsed.rows[0]).toMatchObject({
      theoreticalBalance: '89',
      packUnits: [
        { name: 'علبة', factor: '12', barcode: '9910000000128' },
        { name: 'كرتونة', factor: '24', barcode: '9910000000241' },
      ],
    });
    expect(parsed.rows[2]?.theoreticalBalance).toBe('0');
    expect(parsed.rows[2]?.packUnits).toBeUndefined();
  });

  it('Excel has the same 13 columns and rows', () => {
    const rows = readXlsx(demoImportXlsx());
    expect(rows[0]?.cells).toEqual([...CYCLE_IMPORT_HEADERS]);
    expect(rows).toHaveLength(DEMO_IMPORT_ROWS.length + 1);
    expect(rows[1]?.cells[4]).toBe('89');
    expect(rows[1]?.cells[9]).toBe('9910000000128');
    expect(rows[1]?.cells[12]).toBe('9910000000241');
    expect(rows[3]?.cells[4]).toBe('0');
  });

  it('production demo seed requires explicit confirmation only with a real company', () => {
    // إنتاج بشركة حقيقية: تأكيد صريح إلزامي، وقيمة خاطئة لا تكفي.
    expect(() => assertDemoSeedAllowed('production', {}, true)).toThrow(/ALLOW_DEMO_SEED=demo/);
    expect(() =>
      assertDemoSeedAllowed('production', { ALLOW_DEMO_SEED: 'demo' }, true),
    ).not.toThrow();
    expect(() => assertDemoSeedAllowed('production', { ALLOW_DEMO_SEED: 'yes' }, true)).toThrow(
      /ALLOW_DEMO_SEED=demo/,
    );
    // قاعدة نظيفة بلا شركات حقيقية (CI): تمر دون تأكيد.
    expect(() => assertDemoSeedAllowed('production', {}, false)).not.toThrow();
    expect(() => assertDemoSeedAllowed('development', {})).not.toThrow();
    expect(() => assertDemoSeedAllowed('test', {})).not.toThrow();
  });
});
