import { csvSafeText, writeCsv } from './csv';

// صف النتيجة كما يصدّره الخادم (الحقول اللازمة فقط). A result row as the server exports it (only the needed fields).
export interface ExportRow {
  barcode: string;
  name: string;
  baseUnit: string;
  theoretical: string;
  counted: string;
  difference: string;
  differencePct: string | null;
  status: string;
  flaggedForRecount: boolean;
  recountPending: boolean;
  round: number;
  // الكمية التالفة بالوحدة الأساسية، منفصلة عن المعدود. The damaged quantity in the base unit, apart from counted.
  damaged: string;
}

export const RESULTS_CSV_HEADER = [
  'barcode',
  'name',
  'base_unit',
  'theoretical',
  'counted',
  'difference',
  'difference_pct',
  'status',
  'flagged_for_recount',
  'recount_pending',
  'round',
  'damaged',
] as const;

// الأرقام تبقى كما هي (السالب رقم لا صيغة)؛ النصوص الحرة (باركود، اسم، وحدة) تُحمى من حقن الصيغ.
// Numbers stay as they are (a negative is a number, not a formula); free text (barcode, name, unit) is guarded against formula injection.
export const resultsToCsv = (rows: readonly ExportRow[]): string =>
  writeCsv([
    [...RESULTS_CSV_HEADER],
    ...rows.map((r) => [
      csvSafeText(r.barcode),
      csvSafeText(r.name),
      csvSafeText(r.baseUnit),
      r.theoretical,
      r.counted,
      r.difference,
      r.differencePct ?? '',
      r.status,
      r.flaggedForRecount ? 'yes' : 'no',
      r.recountPending ? 'yes' : 'no',
      String(r.round),
      r.damaged,
    ]),
  ]);
