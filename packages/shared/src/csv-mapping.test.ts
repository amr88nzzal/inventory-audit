import { describe, expect, it } from 'vitest';
import {
  buildMappedCsv,
  decodeCsvBytes,
  guessMapping,
  missingRequired,
  readCsvTable,
} from './csv-mapping';
import { guessImportField, ITEMS_IMPORT_COLUMNS, parseItemsCsv } from './import';

describe('decodeCsvBytes', () => {
  // «مثال» بترميز Windows-1256. "مثال" in Windows-1256.
  const w1256 = new Uint8Array([0xe3, 0xcb, 0xc7, 0xe1]);
  it('decodes Windows-1256 Arabic', () => {
    expect(decodeCsvBytes(w1256, 'windows-1256')).toBe('مثال');
  });
  it('the same bytes read as UTF-8 are not the Arabic text, never throw', () => {
    expect(decodeCsvBytes(w1256, 'utf-8')).not.toBe('مثال');
  });
  it('decodes UTF-8', () => {
    expect(decodeCsvBytes(new TextEncoder().encode('حليب'), 'utf-8')).toBe('حليب');
  });
});

describe('readCsvTable', () => {
  it('uses the first row as the header', () => {
    const t = readCsvTable('a,b\n1,2\n3,4\n', { hasHeader: true });
    expect(t.columns).toEqual(['a', 'b']);
    expect(t.rows).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
  });
  it('without a header every row is data and columns are numbered', () => {
    const t = readCsvTable('1,2\n3,4\n', { hasHeader: false });
    expect(t.columns).toEqual(['#1', '#2']);
    expect(t.rows).toHaveLength(2);
  });
  it('honours an explicit delimiter over detection', () => {
    expect(readCsvTable('a;b,c\n1;2,3\n', { delimiter: ',', hasHeader: true }).columns).toEqual([
      'a;b',
      'c',
    ]);
    expect(readCsvTable('a;b,c\n1;2,3\n', { delimiter: ';', hasHeader: true }).columns).toEqual([
      'a',
      'b,c',
    ]);
  });
  it('names blank header cells and widens to the longest row', () => {
    const t = readCsvTable('a,,\n1,2,3,4\n', { hasHeader: true });
    expect(t.columns).toEqual(['a', '#2', '#3', '#4']);
  });
  it('an empty file gives an empty table', () => {
    expect(readCsvTable('', { hasHeader: true })).toEqual({ columns: [], rows: [] });
  });
});

describe('guessMapping', () => {
  it('maps known headers and never gives one field to two columns', () => {
    const cols = ['الباركود', 'اسم الصنف', 'barcode', 'ملاحظات'];
    expect(guessMapping(cols, guessImportField)).toEqual({ barcode: 0, name: 1 });
  });
});

describe('buildMappedCsv', () => {
  const table = readCsvTable('c1,c2,c3\n629,"حليب, كامل",9\n630,عصير,\n', { hasHeader: true });
  it('returns null while a required field is unmapped', () => {
    expect(
      missingRequired(
        ITEMS_IMPORT_COLUMNS.map((c) => ({ ...c, field: c.field })),
        { barcode: 0 },
      ),
    ).toEqual(['name']);
    expect(
      buildMappedCsv(
        table,
        ITEMS_IMPORT_COLUMNS.map((c) => ({ ...c })),
        { barcode: 0 },
      ),
    ).toBeNull();
  });
  it('writes only mapped fields in canonical order, and the server parses it', () => {
    const csv = buildMappedCsv(
      table,
      ITEMS_IMPORT_COLUMNS.map((c) => ({ ...c })),
      {
        barcode: 0,
        name: 1,
        price: 2,
      },
    )!;
    const parsed = parseItemsCsv(csv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows.map((r) => [r.barcode, r.name, r.price])).toEqual([
      ['629', 'حليب, كامل', '9'],
      ['630', 'عصير', undefined],
    ]);
    expect(parsed.ignoredColumns).toEqual([]);
  });
  it('a short row gives empty cells instead of throwing', () => {
    const t = { columns: ['a', 'b'], rows: [['1']] };
    const csv = buildMappedCsv(
      t,
      [
        { field: 'x', header: 'barcode', required: true },
        { field: 'y', header: 'name', required: true },
      ],
      { x: 0, y: 1 },
    )!;
    expect(csv).toContain('1,\r\n');
  });
});
