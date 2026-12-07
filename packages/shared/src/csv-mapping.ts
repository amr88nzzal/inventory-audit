import { parseCsv, writeCsv } from './csv';
import type { CsvDelimiter } from './csv';

// استيراد متقدم: يقرأ المستخدم الملف بترميز وفاصل يختارهما، ويحدد أي عمود يقابل أي حقل، ثم نبني CSV قياسياً
// يفهمه الخادم كما هو. كل ذلك في المتصفح فلا تتغير واجهة الخادم ولا حدوده.
// Advanced import: the user reads the file with a chosen encoding and delimiter and maps columns to fields, then we build a
// standard CSV the server understands unchanged. All of it runs in the browser, so the server API and its limits do not change.
export type CsvEncoding = 'utf-8' | 'windows-1256';
export const CSV_ENCODINGS: readonly CsvEncoding[] = ['utf-8', 'windows-1256'];

// فكّ البايتات بالترميز المختار؛ البايت غير الصالح يصير U+FFFD دون رمي خطأ. Decode bytes with the chosen encoding; an invalid byte becomes U+FFFD, never an error.
export const decodeCsvBytes = (bytes: ArrayBuffer | Uint8Array, encoding: CsvEncoding): string =>
  new TextDecoder(encoding).decode(bytes);

export interface CsvTable {
  // أسماء الأعمدة: من صف الرأس، أو «عمود N» إن لم يكن هناك رأس. Column names: from the header row, or "Column N" when there is none.
  columns: string[];
  rows: string[][];
}

// يقرأ النص جدولاً. `hasHeader=false` يعامل كل الصفوف بيانات ويسمّي الأعمدة بأرقامها.
// Reads text as a table. `hasHeader=false` treats every row as data and names the columns by number.
export const readCsvTable = (
  text: string,
  options: { delimiter?: CsvDelimiter; hasHeader: boolean },
): CsvTable => {
  const all = parseCsv(text, options.delimiter).map((r) => r.cells);
  const width = all.reduce((m, r) => Math.max(m, r.length), 0);
  if (options.hasHeader && all.length > 0) {
    const header = all[0]!;
    return {
      columns: Array.from({ length: width }, (_, i) => header[i]?.trim() || `#${i + 1}`),
      rows: all.slice(1),
    };
  }
  return { columns: Array.from({ length: width }, (_, i) => `#${i + 1}`), rows: all };
};

export interface MappingTarget {
  field: string;
  // العنوان القياسي الذي سيُكتب في الملف المبني. The canonical header written into the built file.
  header: string;
  required: boolean;
}

// تعيين تلقائي: كل عمود يُسند لأول حقل يعرفه، ولا يُسند حقل لعمودين. Auto mapping: each column goes to the first field it matches, and no field is given to two columns.
export const guessMapping = (
  columns: readonly string[],
  guess: (header: string) => string | null,
): Record<string, number> => {
  const out: Record<string, number> = {};
  columns.forEach((c, i) => {
    const f = guess(c);
    if (f !== null && !(f in out)) out[f] = i;
  });
  return out;
};

// الحقول الإلزامية غير المعيَّنة. Required fields left unmapped.
export const missingRequired = (
  targets: readonly MappingTarget[],
  mapping: Readonly<Record<string, number | undefined>>,
): string[] =>
  targets.filter((t) => t.required && mapping[t.field] === undefined).map((t) => t.field);

// يبني CSV قياسياً من الجدول والتعيين؛ الحقول غير المعيَّنة لا تُكتب (فتبقى قيمها الحالية). null إن نقص حقل إلزامي.
// Builds a standard CSV from the table and mapping; unmapped fields are not written (so existing values stay). null if a required field is missing.
export const buildMappedCsv = (
  table: CsvTable,
  targets: readonly MappingTarget[],
  mapping: Readonly<Record<string, number | undefined>>,
): string | null => {
  if (missingRequired(targets, mapping).length > 0) return null;
  const used = targets.filter((t) => mapping[t.field] !== undefined);
  const rows = [
    used.map((t) => t.header),
    ...table.rows.map((r) => used.map((t) => r[mapping[t.field]!] ?? '')),
  ];
  return writeCsv(rows);
};
