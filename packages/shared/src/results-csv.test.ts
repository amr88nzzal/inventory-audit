import { describe, expect, it } from 'vitest';
import { csvSafeText, parseCsv, writeCsv } from './index';
import { resultsToCsv } from './results-csv';
import type { ExportRow } from './results-csv';

const ROW: ExportRow = {
  barcode: '6290001',
  name: 'حليب',
  baseUnit: 'قطعة',
  theoretical: '10',
  counted: '4',
  difference: '-6',
  differencePct: '-60',
  status: 'short',
  flaggedForRecount: true,
  recountPending: false,
  round: 2,
  damaged: '3',
};

describe('writeCsv', () => {
  it('starts with a BOM, uses CRLF and ends with a newline', () => {
    const out = writeCsv([['a', 'b']]);
    expect(out).toBe('﻿a,b\r\n');
  });
  it('quotes fields with commas, quotes or newlines and doubles inner quotes', () => {
    const out = writeCsv([['a,b', 'say "hi"', 'x\ny', 'plain']]);
    expect(out).toBe('﻿"a,b","say ""hi""","x\ny",plain\r\n');
  });
  it('round-trips through parseCsv', () => {
    const rows = [
      ['h1', 'h2'],
      ['a,b', 'say "hi"'],
      ['x\ny', 'نص'],
    ];
    const parsed = parseCsv(writeCsv(rows), ',').map((r) => r.cells);
    expect(parsed).toEqual(rows);
  });
});

describe('csvSafeText', () => {
  it.each(['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx'])('prefixes %j', (v) => {
    expect(csvSafeText(v)).toBe(`'${v}`);
  });
  it.each(['حليب', '6290001', 'a=b', ''])('leaves %j alone', (v) => {
    expect(csvSafeText(v)).toBe(v);
  });
});

describe('resultsToCsv', () => {
  it('writes the header and a row; a negative number stays a number', () => {
    const lines = resultsToCsv([ROW]).replace('﻿', '').split('\r\n');
    expect(lines[0]).toBe(
      'barcode,name,base_unit,theoretical,counted,difference,difference_pct,status,flagged_for_recount,recount_pending,round,damaged',
    );
    expect(lines[1]).toBe('6290001,حليب,قطعة,10,4,-6,-60,short,yes,no,2,3');
  });
  it('leaves the percent empty when it is null', () => {
    const line = resultsToCsv([{ ...ROW, differencePct: null }]).split('\r\n')[1];
    expect(line).toContain(',-6,,short,');
  });
  it('guards barcode, name and unit against formula injection but not the numbers', () => {
    const out = resultsToCsv([{ ...ROW, barcode: '=1+1', name: '@x', baseUnit: '+y' }]);
    expect(out).toContain("'=1+1,'@x,'+y,10,4,-6,");
  });
  it('only a header for no rows', () => {
    expect(resultsToCsv([]).split('\r\n')).toHaveLength(2);
  });
});
