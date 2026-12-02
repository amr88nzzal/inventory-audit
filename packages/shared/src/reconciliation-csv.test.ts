import { describe, expect, it } from 'vitest';
import { parseCsv, reconciliationToCsv } from './index';
import type { ReconciliationInput } from './index';

const R = (over: Partial<ReconciliationInput>): ReconciliationInput => ({
  barcode: '6290001',
  name: 'حليب',
  baseUnit: 'قطعة',
  theoretical: '10',
  counted: '7',
  difference: '-3',
  unitPrice: '2.5',
  ...over,
});
const cells = (csv: string): string[][] => parseCsv(csv).map((r) => r.cells);

describe('reconciliationToCsv', () => {
  it('writes a signed adjustment, its direction and the exact value', () => {
    const [head, a, b] = cells(
      reconciliationToCsv(7, 'الرئيسي', [
        R({}),
        R({ barcode: '2', counted: '12', difference: '2.1', unitPrice: '0.1' }),
      ]),
    ) as [string[], string[], string[]];
    expect(head[7]).toBe('adjustment');
    expect(a).toEqual([
      '7',
      'الرئيسي',
      '6290001',
      'حليب',
      'قطعة',
      '10',
      '7',
      '-3',
      'decrease',
      '2.5',
      '-7.5',
    ]);
    // 2.1 × 0.1 = 0.21 بلا خطأ عائم. no floating error.
    expect(b.slice(7)).toEqual(['2.1', 'increase', '0.1', '0.21']);
  });
  it('drops matching items', () => {
    const out = cells(
      reconciliationToCsv(1, 'w', [R({ difference: '0' }), R({ difference: '0.000' })]),
    );
    expect(out).toHaveLength(1);
  });
  it('leaves price and value empty when the item has no price', () => {
    const [, row] = cells(reconciliationToCsv(1, 'w', [R({ unitPrice: null })])) as [
      string[],
      string[],
    ];
    expect(row.slice(9)).toEqual(['', '']);
  });
  it('guards free text against formula injection', () => {
    const [, row] = cells(reconciliationToCsv(1, '=cmd', [R({ name: '=1+1' })])) as [
      string[],
      string[],
    ];
    expect(row[1]).not.toMatch(/^=/);
    expect(row[3]).not.toMatch(/^=/);
  });
});
