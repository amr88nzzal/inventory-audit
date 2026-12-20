import { z } from 'zod';
import { parseCsv, CsvError, csvSafeText, writeCsv } from './csv';
import {
  barcodeSchema,
  factorSchema,
  nameSchema,
  percentSchema,
  priceSchema,
  shortText,
} from './items';
import { normalizeSearch } from './search';

// حدود الاستيراد: تحمي الذاكرة والمعاملة. Import limits: they protect memory and the transaction.
export const IMPORT_MAX_ROWS = 20_000;
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const IMPORT_ERRORS_CAP = 200;

export type ImportField =
  | 'barcode'
  | 'name'
  | 'sku'
  | 'price'
  | 'supplier'
  | 'category'
  | 'accountNo'
  | 'baseUnit'
  | 'tolerancePct'
  | 'barcodes'
  // وحدات تعبئة بأعمدة القديم المجرَّبة ثم مرقّمة حتى 10 (حد الوحدات للمادة).
  // Pack units in the proven legacy columns, then numbered up to 10 (the per-item unit cap).
  | 'packUnit'
  | 'packFactor'
  | 'packBarcode'
  | `packUnit${2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10}`
  | `packFactor${2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10}`
  | `packBarcode${2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10}`
  // الرصيد النظري في ملف الدورة: يُحمل مع الصف ولا يُلزم. Theoretical balance in the cycle file: carried on the row, never required.
  | 'theoreticalBalance';

// أسماء الأعمدة المقبولة (بعد التطبيع: حروف صغيرة، بلا فراغات أو _ أو -، وأشكال الألف واحدة).
// Accepted column names (normalised: lowercase, no spaces/_/-, one alef form).
export const PACK_UNIT_SLOTS = 10;
const packAliases = (kind: 'unit' | 'factor' | 'barcode'): Partial<Record<ImportField, string[]>> =>
  Object.fromEntries(
    Array.from({ length: PACK_UNIT_SLOTS - 2 }, (_, i) => i + 3).map((n) => [
      kind === 'unit' ? `packUnit${n}` : kind === 'factor' ? `packFactor${n}` : `packBarcode${n}`,
      kind === 'unit'
        ? [`packunit${n}`, `وحدةالتعبئة${n}`, `وحدةتعبئة${n}`]
        : kind === 'factor'
          ? [`packfactor${n}`, `packqty${n}`, `معاملالتعبئة${n}`, `كميةالتعبئة${n}`]
          : [`packbarcode${n}`, `باركودالتعبئة${n}`, `باركودتعبئة${n}`],
    ]),
  ) as Partial<Record<ImportField, string[]>>;

const ALIASES = {
  barcode: ['barcode', 'الباركود', 'باركود'],
  name: ['name', 'itemname', 'الاسم', 'اسمالصنف', 'اسم'],
  sku: ['sku', 'code', 'itemcode', 'الرمز', 'رمزالصنف', 'رقمالصنف', 'رمز المادة'],
  price: ['price', 'السعر', 'سعر'],
  supplier: ['supplier', 'vendor', 'المورد', 'مورد'],
  category: ['category', 'group', 'الفئة', 'فئة', 'المجموعة', 'المجموعة/الفئة'],
  accountNo: ['accountno', 'account', 'رقمالحساب', 'الحساب'],
  baseUnit: [
    'unit',
    'baseunit',
    'الوحدة',
    'وحدة',
    'الوحدهالاساسيه',
    'الوحدةالاساسية',
    'الوحدة الأساسية',
  ],
  tolerancePct: ['tolerancepct', 'tolerance', 'نسبةالتفاوت', 'التفاوت'],
  // باركودات بديلة مفصولة بـ | في خلية واحدة. Alternative barcodes separated by | in one cell.
  barcodes: [
    'barcodes',
    'altbarcodes',
    'alternativebarcodes',
    'الباركوداتالبديلة',
    'باركوداتبديلة',
    'باركوداتاضافية',
  ],
  packUnit: ['packunit', 'وحدةالتعبئة', 'وحدةتعبئة'],
  packFactor: ['packfactor', 'packqty', 'معاملالتعبئة', 'كميةالتعبئة'],
  packBarcode: ['packbarcode', 'باركودالتعبئة', 'باركودتعبئة'],
  packUnit2: ['packunit2', 'وحدةالتعبئة2', 'وحدةتعبئة2'],
  packFactor2: ['packfactor2', 'packqty2', 'معاملالتعبئة2', 'كميةالتعبئة2'],
  packBarcode2: ['packbarcode2', 'باركودالتعبئة2', 'باركودتعبئة2'],
  ...packAliases('unit'),
  ...packAliases('factor'),
  ...packAliases('barcode'),
  theoreticalBalance: ['theoreticalbalance', 'الرصيدالنظري', 'رصيدنظري'],
} as Record<ImportField, string[]>;

const headerKey = (h: string): string => normalizeSearch(h).replace(/[\s_\-.]/g, '');
const ALIAS_INDEX: ReadonlyMap<string, ImportField> = new Map(
  (Object.entries(ALIASES) as [ImportField, string[]][]).flatMap(([field, names]) =>
    names.map((n) => [headerKey(n), field] as const),
  ),
);

export interface ImportRow {
  line: number;
  barcode: string;
  name: string;
  sku?: string;
  price?: string;
  supplier?: string;
  category?: string;
  accountNo?: string;
  baseUnit?: string;
  tolerancePct?: string;
  // باركودات بديلة صالحة بلا تكرار وبلا الباركود الأساسي. Valid alternative barcodes, deduplicated and without the primary one.
  altBarcodes?: string[];
  // حتى 10 وحدات تعبئة من أعمدة الملف. Up to 10 pack units from the file columns.
  packUnits?: { name: string; factor: string; barcode?: string }[];
  // رصيد نظري اختياري بالوحدة الأساسية؛ غيابه ليس صفراً. Optional theoretical balance in the base unit; absent is not zero.
  theoreticalBalance?: string;
}

export interface ImportRowError {
  line: number;
  field: ImportField | null;
  code: string;
  message: string;
}

export interface ParsedImport {
  rows: ImportRow[];
  errors: ImportRowError[];
  // أعمدة لم يُعرف اسمها فتجاهلناها. Columns we did not recognise and ignored.
  ignoredColumns: string[];
  totalRows: number;
}

export class ImportFileError extends Error {
  constructor(
    public readonly code:
      'EMPTY_FILE' | 'MISSING_COLUMNS' | 'TOO_MANY_ROWS' | 'BAD_CSV' | 'DUPLICATE_COLUMNS',
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

// الأرقام العربية-الهندية والفاصلة العربية تُحوَّل لتقبل الأرقام من أي لوحة مفاتيح.
// Arabic-Indic digits and the Arabic decimal mark are converted so any keyboard works.
export const normalizeNumberText = (v: string): string =>
  v
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫,]/g, '.')
    .replace(/[٬\s]/g, '');

// نفس نمط BALANCE_PATTERN في balances-import (لا نستورده تجنباً لدورة استيراد): غير سالب، 3 منازل كحد أقصى.
// The same pattern as BALANCE_PATTERN in balances-import (not imported, to avoid a cycle): non-negative, at most 3 decimals.
const theoreticalBalanceSchema = z
  .string()
  .trim()
  .regex(
    /^\d{1,15}(\.\d{1,3})?$/,
    'Theoretical balance must be a non-negative number with at most 3 decimals',
  );

const packSchemas = (): Partial<Record<ImportField, z.ZodType<string>>> =>
  Object.fromEntries(
    Array.from({ length: PACK_UNIT_SLOTS - 2 }, (_, i) => i + 3).flatMap((n) => [
      [`packUnit${n}`, shortText],
      [`packFactor${n}`, factorSchema],
      [`packBarcode${n}`, barcodeSchema],
    ]),
  ) as Partial<Record<ImportField, z.ZodType<string>>>;

const FIELD_SCHEMAS = {
  barcode: barcodeSchema,
  name: nameSchema,
  sku: shortText,
  price: priceSchema,
  supplier: shortText,
  category: shortText,
  accountNo: shortText,
  baseUnit: shortText,
  tolerancePct: percentSchema,
  barcodes: shortText,
  packUnit: shortText,
  packFactor: factorSchema,
  packBarcode: barcodeSchema,
  packUnit2: shortText,
  packFactor2: factorSchema,
  packBarcode2: barcodeSchema,
  ...packSchemas(),
  theoreticalBalance: theoreticalBalanceSchema,
} as Record<ImportField, z.ZodType<string>>;
const NUMERIC: ReadonlySet<ImportField> = new Set<ImportField>([
  'price',
  'tolerancePct',
  'theoreticalBalance',
  ...Array.from({ length: PACK_UNIT_SLOTS }, (_, i) =>
    i === 0 ? 'packFactor' : (`packFactor${i + 1}` as ImportField),
  ),
]);
const REQUIRED: readonly ImportField[] = ['barcode', 'name'];

export const parseItemsCsv = (text: string): ParsedImport => {
  let table;
  try {
    table = parseCsv(text);
  } catch (e) {
    if (e instanceof CsvError) throw new ImportFileError('BAD_CSV', e.message);
    throw e;
  }
  return parseItemsRows(table);
};

// نفس تحقق CSV على جدول جاهز (من XLSX مثلاً): الصف الأول رؤوس، وline رقم السطر الحقيقي في المصدر.
// The same validation as CSV over a ready table (from XLSX, say): first row is the header, line is the true source line.
export const parseItemsRows = (table: { line: number; cells: string[] }[]): ParsedImport => {
  const header = table[0];
  if (!header) throw new ImportFileError('EMPTY_FILE', 'The file is empty');
  const body = table.slice(1);
  if (body.length === 0) throw new ImportFileError('EMPTY_FILE', 'The file has no data rows');
  if (body.length > IMPORT_MAX_ROWS)
    throw new ImportFileError('TOO_MANY_ROWS', `At most ${IMPORT_MAX_ROWS} rows per import`, {
      max: IMPORT_MAX_ROWS,
      got: body.length,
    });

  const columnOf = new Map<ImportField, number>();
  const ignoredColumns: string[] = [];
  const duplicated: string[] = [];
  header.cells.forEach((h, i) => {
    const field = ALIAS_INDEX.get(headerKey(h));
    if (!field) {
      if (h !== '') ignoredColumns.push(h);
    } else if (columnOf.has(field)) duplicated.push(h);
    else columnOf.set(field, i);
  });
  if (duplicated.length > 0)
    throw new ImportFileError('DUPLICATE_COLUMNS', 'A column appears twice', {
      columns: duplicated,
    });
  const missing = REQUIRED.filter((f) => !columnOf.has(f));
  if (missing.length > 0)
    throw new ImportFileError('MISSING_COLUMNS', 'Required columns are missing', { missing });

  const rows: ImportRow[] = [];
  const errors: ImportRowError[] = [];
  const seenBarcode = new Map<string, number>();
  const seenSku = new Map<string, number>();

  for (const r of body) {
    const out: Record<string, string> = {};
    const rowErrors: ImportRowError[] = [];
    const alts: string[] = [];
    for (const [field, idx] of columnOf) {
      const raw = r.cells[idx] ?? '';
      if (field === 'barcodes') {
        // كل جزء يُتحقق منه باركوداً مستقلاً؛ الفارغ يُهمل. Each part is validated as a barcode on its own; blanks are skipped.
        for (const part of raw.split('|').map((x) => x.trim())) {
          if (part === '') continue;
          const ok = barcodeSchema.safeParse(part);
          if (ok.success) alts.push(ok.data);
          else
            rowErrors.push({
              line: r.line,
              field: 'barcodes',
              code: 'INVALID_VALUE',
              message: `Invalid barcode: ${part.slice(0, 40)}`,
            });
        }
        continue;
      }
      if (raw === '') continue; // الخلية الفارغة = اترك القيمة كما هي. Blank = leave the value as it is.
      const value = NUMERIC.has(field) ? normalizeNumberText(raw) : raw;
      const parsed = FIELD_SCHEMAS[field].safeParse(value);
      if (parsed.success) out[field] = parsed.data;
      else
        rowErrors.push({
          line: r.line,
          field,
          code: 'INVALID_VALUE',
          message: parsed.error.issues[0]?.message ?? 'Invalid value',
        });
    }
    for (const f of REQUIRED)
      if (!out[f] && !rowErrors.some((e) => e.field === f))
        rowErrors.push({ line: r.line, field: f, code: 'REQUIRED', message: 'Required' });

    if (out['barcode']) {
      const first = seenBarcode.get(out['barcode']);
      if (first !== undefined)
        rowErrors.push({
          line: r.line,
          field: 'barcode',
          code: 'DUPLICATE_IN_FILE',
          message: `Barcode already appears on line ${first}`,
        });
      else seenBarcode.set(out['barcode'], r.line);
    }
    // الباركودات البديلة: بلا تكرار داخل الخلية ولا الأساسي نفسه، ولا يظهر أي منها في صف آخر أساسياً أو بديلاً.
    // Alternatives: no repeats inside the cell, none equal to the primary, and none may appear on another line as primary or alternative.
    const altSet = [...new Set(alts)].filter((a) => a !== out['barcode']);
    for (const a of altSet) {
      const first = seenBarcode.get(a);
      if (first !== undefined)
        rowErrors.push({
          line: r.line,
          field: 'barcodes',
          code: 'DUPLICATE_IN_FILE',
          message: `Barcode ${a} already appears on line ${first}`,
        });
      else seenBarcode.set(a, r.line);
    }
    // وحدات التعبئة: أي خلية من الثلاثية تُلزم الاسم والمعامل معاً، والباركود اختياري.
    // Pack units: any cell of the trio requires name and factor together; the barcode is optional.
    const packUnits: { name: string; factor: string; barcode?: string }[] = [];
    const trios = Array.from({ length: PACK_UNIT_SLOTS }, (_, i) => {
      const n = i === 0 ? '' : String(i + 1);
      return [`packUnit${n}`, `packFactor${n}`, `packBarcode${n}`] as const;
    });
    for (const [nameF, factorF, barcodeF] of trios) {
      const name = out[nameF];
      const factor = out[factorF];
      const barcode = out[barcodeF];
      if (!name && !factor && !barcode) continue;
      if (!name || !factor) {
        // قيمة حاضرة لكن غير صالحة خطؤها مسجل أصلاً فلا نضاعفه بـ«مطلوب».
        // A present-but-invalid value already has its error; do not double it with "required".
        const missing = (!name ? nameF : factorF) as ImportField;
        if (!rowErrors.some((e) => e.field === missing))
          rowErrors.push({
            line: r.line,
            field: missing,
            code: 'REQUIRED',
            message: 'Pack unit name and factor are required together',
          });
        continue;
      }
      if (out['baseUnit'] && name.toLowerCase() === out['baseUnit'].toLowerCase())
        rowErrors.push({
          line: r.line,
          field: nameF as ImportField,
          code: 'BASE_UNIT_CONFLICT',
          message: 'A pack unit cannot repeat the base unit name',
        });
      if (packUnits.some((u) => u.name.toLowerCase() === name.toLowerCase()))
        rowErrors.push({
          line: r.line,
          field: nameF as ImportField,
          code: 'DUPLICATE_IN_FILE',
          message: `Pack unit ${name} is listed twice`,
        });
      if (barcode) {
        const first = seenBarcode.get(barcode);
        if (first !== undefined)
          rowErrors.push({
            line: r.line,
            field: barcodeF as ImportField,
            code: 'DUPLICATE_IN_FILE',
            message: `Barcode ${barcode} already appears on line ${first}`,
          });
        else seenBarcode.set(barcode, r.line);
      }
      packUnits.push({ name, factor, ...(barcode ? { barcode } : {}) });
    }
    if (out['sku']) {
      const key = out['sku'].toLowerCase();
      const first = seenSku.get(key);
      if (first !== undefined)
        rowErrors.push({
          line: r.line,
          field: 'sku',
          code: 'DUPLICATE_IN_FILE',
          message: `Code already appears on line ${first}`,
        });
      else seenSku.set(key, r.line);
    }

    // حقول أعمدة التعبئة جُمعت في packUnits فلا تبقى مفردة في الصف.
    // The pack column fields were gathered into packUnits, so they do not stay loose on the row.
    for (let i = 0; i < PACK_UNIT_SLOTS; i++) {
      const n = i === 0 ? '' : String(i + 1);
      delete out[`packUnit${n}`];
      delete out[`packFactor${n}`];
      delete out[`packBarcode${n}`];
    }
    if (rowErrors.length > 0) errors.push(...rowErrors);
    else
      rows.push({
        line: r.line,
        ...(out as Omit<ImportRow, 'line' | 'altBarcodes' | 'packUnits'>),
        ...(altSet.length > 0 ? { altBarcodes: altSet } : {}),
        ...(packUnits.length > 0 ? { packUnits } : {}),
      });
  }
  return { rows, errors, ignoredColumns, totalRows: body.length };
};

// نموذج استيراد الأصناف: أعمدة عربية كما يقبلها المستورد، وصفوف مثال تغطي الحالات
// (أساسي فقط، بديلان، وحدتا تعبئة بباركوديهما، صفر بلا تعبئة). الأسماء تبدأ بـ«مثال:»
// كي تُحذف أو تُستبدل قبل الاستيراد الحقيقي، وإن استُوردت كما هي أنشأت أصناف مثال واضحة.
// Items import template: Arabic columns as the importer accepts them, example rows covering
// the cases (primary only, two alternatives, two pack units with barcodes, zero/no pack).
// Names start with «مثال:» so they are deleted/replaced before a real import; importing as-is
// only creates clearly-labelled example items.
export const ITEMS_IMPORT_TEMPLATE_HEADERS: readonly string[] = [
  'الباركود',
  'الاسم',
  'رمز الصنف',
  'السعر',
  'الفئة',
  'المورد',
  'الوحدة الأساسية',
  'نسبة التفاوت',
  'رقم الحساب',
  'الباركودات البديلة',
  'وحدة التعبئة',
  'معامل التعبئة',
  'باركود التعبئة',
  'وحدة التعبئة 2',
  'معامل التعبئة 2',
  'باركود التعبئة 2',
];

export const ITEMS_IMPORT_TEMPLATE_ROWS: readonly (readonly string[])[] = [
  // 1) باركود أساسي فقط. Primary barcode only.
  [
    '6281000000011',
    'مثال: عصير برتقال 1 لتر',
    'EX-001',
    '1.25',
    'مشروبات',
    'مورد المثال',
    'قطعة',
    '2',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
  ],
  // 2) باركودان بديلان مفصولان بـ | في خلية واحدة، ومسح أيٍّ منهما ×1. Two alternatives separated by |, each scans as ×1.
  [
    '6281000000103',
    'مثال: حليب كامل الدسم 1 لتر',
    'EX-002',
    '0.95',
    'مبردات',
    'شركة الألبان',
    'قطعة',
    '',
    'ACC-COLD',
    '6281000000110|6281000000127',
    '',
    '',
    '',
    '',
    '',
    '',
  ],
  // 3) وحدتا تعبئة بباركوديهما: كرتونة ×12 وصندوق ×24. Two pack units with barcodes: carton ×12 and box ×24.
  [
    '6281000000202',
    'مثال: مياه معدنية 330 مل',
    'EX-003',
    '0.30',
    'مشروبات',
    'مورد المثال',
    'قارورة',
    '1',
    '',
    '',
    'كرتونة',
    '12',
    '6281000000219',
    'صندوق',
    '24',
    '6281000000226',
  ],
  // 4) سعر وتفاوت صفر وبلا وحدات تعبئة. Zero price/tolerance and no pack units.
  [
    '6281000000301',
    'مثال: صنف بلا تعبئة',
    'EX-004',
    '0',
    'مواد غذائية',
    '',
    'قطعة',
    '0',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
  ],
];

// قالب CSV جاهز للتنزيل: BOM وفاصل ; كي يفتحه Excel العربي صحيحاً.
// A downloadable CSV template: BOM and ; separator so Arabic Excel opens it correctly.
export const ITEMS_IMPORT_TEMPLATE =
  '﻿' +
  [ITEMS_IMPORT_TEMPLATE_HEADERS, ...ITEMS_IMPORT_TEMPLATE_ROWS]
    .map((row) => row.join(';'))
    .join('\r\n') +
  '\r\n';

// عنوان العمود القياسي لكل حقل (ما يفهمه الخادم)، مع إلزاميته؛ يستعمله تعيين الأعمدة في الواجهة.
// The canonical header for each field (what the server understands) and whether it is required; used by the column mapping in the UI.
export const ITEMS_IMPORT_COLUMNS: readonly {
  field: ImportField;
  header: string;
  required: boolean;
}[] = [
  { field: 'barcode', header: 'barcode', required: true },
  { field: 'name', header: 'name', required: true },
  { field: 'sku', header: 'sku', required: false },
  { field: 'price', header: 'price', required: false },
  { field: 'category', header: 'category', required: false },
  { field: 'supplier', header: 'supplier', required: false },
  { field: 'baseUnit', header: 'unit', required: false },
  { field: 'tolerancePct', header: 'tolerance_pct', required: false },
  { field: 'accountNo', header: 'account_no', required: false },
  { field: 'barcodes', header: 'barcodes', required: false },
  { field: 'packUnit', header: 'pack_unit', required: false },
  { field: 'packFactor', header: 'pack_factor', required: false },
  { field: 'packBarcode', header: 'pack_barcode', required: false },
  { field: 'packUnit2', header: 'pack_unit2', required: false },
  { field: 'packFactor2', header: 'pack_factor2', required: false },
  { field: 'packBarcode2', header: 'pack_barcode2', required: false },
  // في النهاية حتى لا ينكسر ترتيب قائم. Last, so no existing order breaks.
  { field: 'theoreticalBalance', header: 'theoretical_balance', required: false },
];

// أعمدة ملف الدورة الـ13 بترتيب الملف الذهبي المجرَّب. The 13 cycle-file columns in the proven golden order.
export const CYCLE_IMPORT_HEADERS: readonly string[] = [
  'الباركود',
  'الاسم',
  'المورد',
  'المجموعة/الفئة',
  'الرصيد النظري',
  'الوحدة الأساسية',
  'رمز المادة',
  'وحدة التعبئة',
  'معامل التعبئة',
  'باركود التعبئة',
  'وحدة التعبئة 2',
  'معامل التعبئة 2',
  'باركود التعبئة 2',
];

// قالب الدورة: BOM ورؤوس مفصولة ; (فاصل Excel العربي) وصف مثال واحد. Cycle template: BOM, ;-separated headers (Arabic Excel), one example row.
export const CYCLE_IMPORT_TEMPLATE =
  '\uFEFF' +
  CYCLE_IMPORT_HEADERS.join(';') +
  '\r\n' +
  '6281000000011;مياه 330 مل;مورد المثال;مشروبات;240;قارورة;WATER-330;صندوق;24;6281000000028;;;\r\n';

// صف تصدير الأصناف: نفس أعمدة الاستيراد كي يعود الملف كما خرج (ذهاباً وعودة).
// An items export row: the same columns as import, so the file returns as it left (round trip).
export interface ExportItemRow {
  barcode: string;
  name: string;
  sku: string | null;
  price: string | null;
  category: string | null;
  supplier: string | null;
  baseUnit: string;
  tolerancePct: string | null;
  accountNo: string | null;
  altBarcodes: string[];
  // كل وحدات التعبئة تُصدَّر؛ الأعمدة تتسع بعددها (وحدتان كحد أدنى للتوافق).
  // Every pack unit is exported; the columns widen to fit (two minimum, for compatibility).
  packUnits: { name: string; factor: string; barcode: string | null }[];
}

export const itemsToCsv = (rows: readonly ExportItemRow[]): string => {
  const slots = Math.max(2, ...rows.map((r) => r.packUnits.length));
  const packHeaders = Array.from({ length: slots }, (_, i) => {
    const n = i === 0 ? '' : String(i + 1);
    return [`pack_unit${n}`, `pack_factor${n}`, `pack_barcode${n}`];
  }).flat();
  const baseHeaders = ITEMS_IMPORT_COLUMNS.map((c) => c.header).filter(
    (h) => !h.startsWith('pack_') && h !== 'theoretical_balance',
  );
  return writeCsv([
    [...baseHeaders, ...packHeaders, 'theoretical_balance'],
    ...rows.map((r) => [
      csvSafeText(r.barcode),
      csvSafeText(r.name),
      csvSafeText(r.sku ?? ''),
      r.price ?? '',
      csvSafeText(r.category ?? ''),
      csvSafeText(r.supplier ?? ''),
      csvSafeText(r.baseUnit),
      r.tolerancePct ?? '',
      csvSafeText(r.accountNo ?? ''),
      r.altBarcodes.map(csvSafeText).join('|'),
      ...Array.from({ length: slots }, (_, i) => {
        const u = r.packUnits[i];
        return [csvSafeText(u?.name ?? ''), u?.factor ?? '', csvSafeText(u?.barcode ?? '')];
      }).flat(),
      // عمود الرصيد النظري فارغ في التصدير الحالي كي يبقى الصف مستطيلاً. Theoretical-balance column stays blank in this export so rows stay rectangular.
      '',
    ]),
  ]);
};

// يخمّن حقل الاستيراد من عنوان عمود بالأسماء المقبولة نفسها؛ null إن لم يُعرف.
// Guesses the import field from a column header using the same accepted names; null if unknown.
export const guessImportField = (header: string): ImportField | null =>
  ALIAS_INDEX.get(headerKey(header)) ?? null;
