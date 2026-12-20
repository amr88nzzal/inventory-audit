import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CYCLE_IMPORT_HEADERS } from '@inventory/shared';
import { writeXlsx } from './xlsx';

// ملفا استيراد تجريبيان بالأعمدة الـ13 نفسها (CSV وExcel) لتجربة ملف الدورة دون بيانات حقيقية.
// Two demo import files with the same 13 columns (CSV and Excel) for trying the cycle file safely.
export const DEMO_IMPORT_ROWS: readonly (readonly (string | number)[])[] = [
  [
    '9900000000028',
    'مياه معدنية 500 مل',
    'مصنع الواحة',
    'مشروبات',
    89,
    'قطعة',
    'DEMO-WATER-500',
    'علبة',
    12,
    '9910000000128',
    'كرتونة',
    24,
    '9910000000241',
  ],
  [
    '9900000000011',
    'عصير برتقال 1 لتر',
    'مصنع الواحة',
    'مشروبات',
    120,
    'قطعة',
    'DEMO-JUICE-1L',
    'كرتونة',
    12,
    '9910000000012',
    '',
    '',
    '',
  ],
  [
    '9900000000141',
    'صنف رصيده صفر حقيقي',
    'شركة الحبوب',
    'مواد غذائية',
    0,
    'قطعة',
    'DEMO-TRUE-ZERO',
    '',
    '',
    '',
    '',
    '',
    '',
  ],
  [
    '9900000000158',
    'صنف جديد من ملف الدورة التجريبي',
    'شركة الصفاء',
    'منظفات',
    40,
    'قطعة',
    'DEMO-CYCLE-NEW',
    'صندوق',
    8,
    '9910000000081',
    '',
    '',
    '',
  ],
];

const csvCell = (v: string | number): string => {
  const s = String(v);
  return /[";\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export const demoImportCsv = (): string =>
  '\uFEFF' +
  [CYCLE_IMPORT_HEADERS, ...DEMO_IMPORT_ROWS]
    .map((row) => row.map(csvCell).join(';'))
    .join('\r\n') +
  '\r\n';

export const demoImportXlsx = (): Buffer =>
  writeXlsx([
    {
      name: 'الأصناف',
      rows: [[...CYCLE_IMPORT_HEADERS], ...DEMO_IMPORT_ROWS.map((r) => [...r])],
      rtl: true,
      freezeRows: 1,
      boldRows: [0],
      widths: [18, 30, 18, 16, 14, 14, 18, 14, 14, 18, 14, 14, 18],
    },
  ]);

export const writeDemoImportFiles = async (dir: string): Promise<{ csv: string; xlsx: string }> => {
  await mkdir(dir, { recursive: true });
  const csv = path.join(dir, 'demo-cycle-import.csv');
  const xlsx = path.join(dir, 'demo-cycle-import.xlsx');
  await writeFile(csv, demoImportCsv(), 'utf8');
  await writeFile(xlsx, demoImportXlsx());
  return { csv, xlsx };
};
