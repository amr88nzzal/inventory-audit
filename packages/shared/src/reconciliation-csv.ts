import Decimal from 'decimal.js';
import { csvSafeText, writeCsv } from './csv';

// صف تسوية: صنف فرقه غير صفر في مهمة مغلقة. A reconciliation row: an item with a non-zero variance in a closed task.
export interface ReconciliationInput {
  barcode: string;
  name: string;
  baseUnit: string;
  theoretical: string;
  counted: string;
  // المعدود ناقص النظري. Counted minus theoretical.
  difference: string;
  // سعر الوحدة الأساسية أو null إن لم يُسجَّل. Base-unit price, or null when none is recorded.
  unitPrice: string | null;
}

export const RECONCILIATION_CSV_HEADER = [
  'task_no',
  'warehouse',
  'barcode',
  'name',
  'base_unit',
  'theoretical',
  'counted',
  'adjustment',
  'direction',
  'unit_price',
  'adjustment_value',
] as const;

// الأصناف المطابقة (فرق صفر) لا تحتاج تسوية فتُستبعد. وقيمة التسوية = الفرق × السعر بالمنازل العشرية الكاملة (لا number).
// Matching items (zero difference) need no adjustment, so they are dropped. The value = difference × price in full decimals (never number).
export const reconciliationToCsv = (
  taskNo: number,
  warehouse: string,
  rows: readonly ReconciliationInput[],
): string =>
  writeCsv([
    [...RECONCILIATION_CSV_HEADER],
    ...rows
      .filter((r) => !new Decimal(r.difference).isZero())
      .map((r) => {
        const diff = new Decimal(r.difference);
        return [
          String(taskNo),
          csvSafeText(warehouse),
          csvSafeText(r.barcode),
          csvSafeText(r.name),
          csvSafeText(r.baseUnit),
          r.theoretical,
          r.counted,
          diff.toFixed(),
          diff.isPositive() ? 'increase' : 'decrease',
          r.unitPrice === null ? '' : new Decimal(r.unitPrice).toFixed(),
          r.unitPrice === null ? '' : diff.times(r.unitPrice).toFixed(),
        ];
      }),
  ]);
