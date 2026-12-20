import type { ImportFileError } from './import';
import { describe, expect, it } from 'vitest';
import {
  CYCLE_IMPORT_HEADERS,
  CYCLE_IMPORT_TEMPLATE,
  guessImportField,
  IMPORT_MAX_ROWS,
  ITEMS_IMPORT_COLUMNS,
  ITEMS_IMPORT_TEMPLATE,
  itemsToCsv,
  normalizeNumberText,
  parseItemsCsv,
  parseItemsRows,
} from './import';

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return (e as ImportFileError).code;
  }
  return undefined;
};

describe('parseItemsCsv', () => {
  it('يقبل أسماء أعمدة إنجليزية وعربية بأي ترتيب', () => {
    const r = parseItemsCsv('الاسم,الباركود,السعر,الفئة\nشاي,111,2.5,مشروبات');
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { line: 2, name: 'شاي', barcode: '111', price: '2.5', category: 'مشروبات' },
    ]);
  });

  it('الخلية الفارغة تُترك غير معرّفة (تُبقي القيمة الحالية)', () => {
    const r = parseItemsCsv('barcode,name,price\n111,A,');
    expect(r.rows[0]).toEqual({ line: 2, barcode: '111', name: 'A' });
  });

  it('يحوّل الأرقام العربية والفاصلة العربية', () => {
    expect(normalizeNumberText('١٢٫٥٠')).toBe('12.50');
    expect(normalizeNumberText('1,5')).toBe('1.5');
    const r = parseItemsCsv('barcode,name,price,tolerance_pct\n1,A,١٢٫٥,٢');
    expect(r.rows[0]).toMatchObject({ price: '12.5', tolerancePct: '2' });
  });

  it('أخطاء الصفوف بأرقام الأسطر والحقول ولا توقف بقية الصفوف', () => {
    const r = parseItemsCsv('barcode,name,price,tolerance_pct\n1,A,x,\n2,,1,\n3,C,1,101\n4,D,1,5');
    expect(r.rows.map((x) => x.barcode)).toEqual(['4']);
    expect(r.errors.map((e) => [e.line, e.field, e.code])).toEqual([
      [2, 'price', 'INVALID_VALUE'],
      [3, 'name', 'REQUIRED'],
      [4, 'tolerancePct', 'INVALID_VALUE'],
    ]);
    expect(r.totalRows).toBe(4);
  });

  it('يرصد تكرار الباركود والرمز داخل الملف على السطر الثاني', () => {
    const r = parseItemsCsv('barcode,name,sku\n1,A,S1\n1,B,S2\n2,C,s1');
    expect(r.rows.map((x) => x.barcode)).toEqual(['1']);
    expect(r.errors.map((e) => [e.line, e.field, e.code])).toEqual([
      [3, 'barcode', 'DUPLICATE_IN_FILE'],
      [4, 'sku', 'DUPLICATE_IN_FILE'],
    ]);
  });

  it('أخطاء الملف: فارغ، أعمدة ناقصة، مكرر، كثير الصفوف، اقتباس مفتوح', () => {
    expect(code(() => parseItemsCsv(''))).toBe('EMPTY_FILE');
    expect(code(() => parseItemsCsv('barcode,name'))).toBe('EMPTY_FILE');
    expect(code(() => parseItemsCsv('barcode,price\n1,2'))).toBe('MISSING_COLUMNS');
    expect(code(() => parseItemsCsv('barcode,الباركود,name\n1,2,3'))).toBe('DUPLICATE_COLUMNS');
    expect(code(() => parseItemsCsv('barcode,name\n"1,2'))).toBe('BAD_CSV');
    const big =
      'barcode,name\n' + Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, i) => `${i},n`).join('\n');
    expect(code(() => parseItemsCsv(big))).toBe('TOO_MANY_ROWS');
  });

  it('الأعمدة المجهولة تُتجاهل وتُذكر', () => {
    const r = parseItemsCsv('barcode,name,color\n1,A,red');
    expect(r.ignoredColumns).toEqual(['color']);
    expect(r.rows[0]).toEqual({ line: 2, barcode: '1', name: 'A' });
  });

  it('القالب نفسه يُقرأ بلا أخطاء وبأمثلته الأربعة', () => {
    const r = parseItemsCsv(ITEMS_IMPORT_TEMPLATE);
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(4);
    // أساسي فقط، ثم بديلان، ثم تعبئتان، ثم صفر بلا تعبئة.
    expect(r.rows[0]?.altBarcodes).toBeUndefined();
    expect(r.rows[0]?.packUnits).toBeUndefined();
    expect(r.rows[2]?.packUnits).toEqual([
      { name: 'كرتونة', factor: '12', barcode: '6281000000219' },
      { name: 'صندوق', factor: '24', barcode: '6281000000226' },
    ]);
    expect(r.rows[3]?.price).toBe('0');
    expect(r.rows[3]?.packUnits).toBeUndefined();
  });
});

describe('parseItemsCsv: alternative barcodes', () => {
  it('reads | separated alternatives, trims, dedupes and drops the primary', () => {
    const r = parseItemsCsv('barcode,name,barcodes\n111,A, 222 | 333 |222||111');
    expect(r.errors).toEqual([]);
    expect(r.rows[0]).toEqual({ line: 2, barcode: '111', name: 'A', altBarcodes: ['222', '333'] });
  });
  it('accepts Arabic headers; a blank cell leaves no alternatives', () => {
    const r = parseItemsCsv('الباركود,الاسم,الباركودات البديلة\n111,A,\n112,B,555');
    expect(r.rows[0]).toEqual({ line: 2, barcode: '111', name: 'A' });
    expect(r.rows[1]?.altBarcodes).toEqual(['555']);
  });
  it('rejects an invalid alternative (spaces) with the barcodes field and keeps other rows', () => {
    const r = parseItemsCsv('barcode,name,barcodes\n111,A,a b\n112,B,');
    expect(r.errors).toMatchObject([{ line: 2, field: 'barcodes', code: 'INVALID_VALUE' }]);
    expect(r.rows.map((x) => x.barcode)).toEqual(['112']);
  });
  it('an alternative may not repeat on another line as primary or alternative (either order)', () => {
    const a = parseItemsCsv('barcode,name,barcodes\n111,A,222\n222,B,');
    expect(a.errors).toMatchObject([{ line: 3, field: 'barcode', code: 'DUPLICATE_IN_FILE' }]);
    const b = parseItemsCsv('barcode,name,barcodes\n222,B,\n111,A,222');
    expect(b.errors).toMatchObject([{ line: 3, field: 'barcodes', code: 'DUPLICATE_IN_FILE' }]);
    const c = parseItemsCsv('barcode,name,barcodes\n111,A,300\n112,B,300');
    expect(c.errors).toMatchObject([{ line: 3, field: 'barcodes' }]);
  });
  it('an alternative may not collide with a pack barcode in the same file (either order)', () => {
    const a = parseItemsCsv(
      'barcode,name,barcodes,pack_unit,pack_factor,pack_barcode\n' +
        '111,A,900,,,\n222,B,,صندوق,24,900',
    );
    expect(a.errors).toMatchObject([{ line: 3, field: 'packBarcode', code: 'DUPLICATE_IN_FILE' }]);
    const b = parseItemsCsv(
      'barcode,name,barcodes,pack_unit,pack_factor,pack_barcode\n' +
        '222,B,,صندوق,24,900\n111,A,900,,,',
    );
    expect(b.errors).toMatchObject([{ line: 3, field: 'barcodes', code: 'DUPLICATE_IN_FILE' }]);
  });
  it('the template still imports cleanly and shows the column', () => {
    const r = parseItemsCsv(ITEMS_IMPORT_TEMPLATE);
    expect(r.errors).toEqual([]);
    expect(r.rows[1]?.altBarcodes).toEqual(['6281000000110', '6281000000127']);
  });
});

describe('parseItemsCsv: pack units', () => {
  it('reads pack columns in English and Arabic headers', () => {
    const r = parseItemsCsv(
      'barcode,name,pack_unit,pack_factor,pack_barcode,pack_unit2,pack_factor2,pack_barcode2\n' +
        '111,A,صندوق,24,111-BOX,علبة,6,111-P6',
    );
    expect(r.errors).toEqual([]);
    expect(r.rows[0]?.packUnits).toEqual([
      { name: 'صندوق', factor: '24', barcode: '111-BOX' },
      { name: 'علبة', factor: '6', barcode: '111-P6' },
    ]);
    const ar = parseItemsCsv(
      'الباركود,الاسم,وحدة التعبئة,معامل التعبئة,باركود التعبئة\n111,A,صندوق,٢٤,111-BOX',
    );
    expect(ar.errors).toEqual([]);
    expect(ar.rows[0]?.packUnits).toEqual([{ name: 'صندوق', factor: '24', barcode: '111-BOX' }]);
  });
  it('requires name and factor together and a factor above 1', () => {
    const a = parseItemsCsv('barcode,name,pack_barcode\n111,A,111-BOX');
    expect(a.errors).toMatchObject([{ line: 2, code: 'REQUIRED' }]);
    const b = parseItemsCsv('barcode,name,pack_unit,pack_factor\n111,A,صندوق,1');
    expect(b.errors).toMatchObject([{ line: 2, field: 'packFactor', code: 'INVALID_VALUE' }]);
  });
  it('a pack barcode may not repeat anywhere in the file', () => {
    const r = parseItemsCsv(
      'barcode,name,pack_unit,pack_factor,pack_barcode\n111,A,صندوق,24,222\n222,B,,,',
    );
    expect(r.errors).toMatchObject([{ line: 3, field: 'barcode', code: 'DUPLICATE_IN_FILE' }]);
  });
  it('three pack units round-trip: export widens past two columns, import reads them back', () => {
    // حبة/علبة ×12/كرتون ×24/طبلية ×480: ما فوق وحدتين كان يُسقَط صامتاً من التصدير.
    const packUnits = [
      { name: 'علبة', factor: '12', barcode: '111-PACK12' },
      { name: 'كرتون', factor: '24', barcode: '111-BOX24' },
      { name: 'طبلية', factor: '480', barcode: '111-PALLET' },
    ];
    const csv = itemsToCsv([
      {
        barcode: '111',
        name: 'A',
        sku: null,
        price: null,
        category: null,
        supplier: null,
        baseUnit: 'حبة',
        tolerancePct: null,
        accountNo: null,
        altBarcodes: [],
        packUnits,
      },
    ]);
    expect(csv).toContain('pack_unit3,pack_factor3,pack_barcode3');
    const r = parseItemsCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.rows[0]?.packUnits).toEqual(packUnits);
    // والرؤوس العربية المرقّمة مقبولة أيضاً. Numbered Arabic headers are accepted too.
    const ar = parseItemsCsv(
      'الباركود,الاسم,وحدة التعبئة,معامل التعبئة,باركود التعبئة,وحدة التعبئة 2,معامل التعبئة 2,باركود التعبئة 2,وحدة التعبئة 3,معامل التعبئة 3,باركود التعبئة 3\n' +
        '111,A,علبة,12,111-PACK12,كرتون,24,111-BOX24,طبلية,480,111-PALLET',
    );
    expect(ar.errors).toEqual([]);
    expect(ar.rows[0]?.packUnits).toEqual(packUnits);
  });
  it('export round-trips through import with pack barcodes intact', () => {
    const csv = itemsToCsv([
      {
        barcode: '111',
        name: 'A',
        sku: null,
        price: null,
        category: null,
        supplier: null,
        baseUnit: 'قطعة',
        tolerancePct: null,
        accountNo: null,
        altBarcodes: ['112'],
        packUnits: [{ name: 'صندوق', factor: '24', barcode: '111-BOX' }],
      },
    ]);
    const r = parseItemsCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.rows[0]).toMatchObject({
      barcode: '111',
      altBarcodes: ['112'],
      packUnits: [{ name: 'صندوق', factor: '24', barcode: '111-BOX' }],
    });
  });
});

describe('parseItemsCsv: cycle file (golden 13 columns)', () => {
  it('reads the golden headers including رمز المادة, المجموعة/الفئة, الوحدة الأساسية, الرصيد النظري', () => {
    const csv =
      CYCLE_IMPORT_HEADERS.join(';') +
      '\n6281000000011;مياه 330 مل;مورد;مشروبات;240.5;قارورة;W-330;صندوق;24;6281000000028;ربطة;6;6281000000035';
    const r = parseItemsCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.ignoredColumns).toEqual([]);
    expect(r.rows[0]).toEqual({
      line: 2,
      barcode: '6281000000011',
      name: 'مياه 330 مل',
      supplier: 'مورد',
      category: 'مشروبات',
      theoreticalBalance: '240.5',
      baseUnit: 'قارورة',
      sku: 'W-330',
      packUnits: [
        { name: 'صندوق', factor: '24', barcode: '6281000000028' },
        { name: 'ربطة', factor: '6', barcode: '6281000000035' },
      ],
    });
  });

  it('the cycle template is BOM + ;-joined golden headers + one clean example row', () => {
    expect(CYCLE_IMPORT_HEADERS).toHaveLength(13);
    expect(CYCLE_IMPORT_TEMPLATE.startsWith('\uFEFF' + CYCLE_IMPORT_HEADERS.join(';'))).toBe(true);
    const r = parseItemsCsv(CYCLE_IMPORT_TEMPLATE);
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      name: 'مياه 330 مل',
      theoreticalBalance: '240',
      packUnits: [{ name: 'صندوق', factor: '24', barcode: '6281000000028' }],
    });
  });

  it('theoretical balance: blank is absent (not zero), 0 is kept, Arabic digits convert', () => {
    const r = parseItemsCsv(
      'barcode;name;الرصيد النظري\n1;A;\n2;B;0\n3;C;١٢٫٥\n4;D;theoreticalbalance',
    );
    expect(r.rows.map((x) => x.theoreticalBalance)).toEqual([undefined, '0', '12.5']);
    expect(r.rows[0]).toEqual({ line: 2, barcode: '1', name: 'A' });
    expect(r.errors).toMatchObject([
      { line: 5, field: 'theoreticalBalance', code: 'INVALID_VALUE' },
    ]);
    const en = parseItemsCsv('barcode,name,theoretical_balance\n1,A,36.125');
    expect(en.rows[0]?.theoreticalBalance).toBe('36.125');
  });

  it('theoretical balance rejects negatives and more than 3 decimals, line by line', () => {
    const r = parseItemsCsv('barcode;name;رصيد نظري\n1;A;-1\n2;B;1.2345\n3;C;1.234\n4;D;1e3');
    expect(r.rows.map((x) => x.barcode)).toEqual(['3']);
    expect(r.errors.map((e) => [e.line, e.field, e.code])).toEqual([
      [2, 'theoreticalBalance', 'INVALID_VALUE'],
      [3, 'theoreticalBalance', 'INVALID_VALUE'],
      [5, 'theoreticalBalance', 'INVALID_VALUE'],
    ]);
  });

  it('golden aliases guess to their fields; theoretical column is last in ITEMS_IMPORT_COLUMNS', () => {
    expect(guessImportField('رمز المادة')).toBe('sku');
    expect(guessImportField('المجموعة/الفئة')).toBe('category');
    expect(guessImportField('الوحدة الأساسية')).toBe('baseUnit');
    expect(guessImportField('الرصيد النظري')).toBe('theoreticalBalance');
    expect(guessImportField('theoretical_balance')).toBe('theoreticalBalance');
    expect(ITEMS_IMPORT_COLUMNS.at(-1)).toEqual({
      field: 'theoreticalBalance',
      header: 'theoretical_balance',
      required: false,
    });
  });

  it('export stays rectangular with the new last column and round-trips', () => {
    const csv = itemsToCsv([
      {
        barcode: '111',
        name: 'A',
        sku: null,
        price: null,
        category: null,
        supplier: null,
        baseUnit: 'قطعة',
        tolerancePct: null,
        accountNo: null,
        altBarcodes: [],
        packUnits: [],
      },
    ]);
    const lines = csv.replace('\uFEFF', '').trimEnd().split('\r\n');
    expect(lines[0]!.split(',')).toHaveLength(ITEMS_IMPORT_COLUMNS.length);
    expect(lines[1]!.split(',')).toHaveLength(ITEMS_IMPORT_COLUMNS.length);
    expect(parseItemsCsv(csv).errors).toEqual([]);
  });
});

describe('parseItemsRows', () => {
  it('validates a ready table keeping true source line numbers', () => {
    const r = parseItemsRows([
      { line: 1, cells: ['الباركود', 'الاسم', 'الرصيد النظري'] },
      { line: 4, cells: ['111', 'A', '10'] },
      { line: 9, cells: ['222', 'B', '-3'] },
    ]);
    expect(r.rows).toEqual([{ line: 4, barcode: '111', name: 'A', theoreticalBalance: '10' }]);
    expect(r.errors).toMatchObject([
      { line: 9, field: 'theoreticalBalance', code: 'INVALID_VALUE' },
    ]);
    expect(r.totalRows).toBe(2);
  });

  it('file-level errors match the CSV path', () => {
    expect(code(() => parseItemsRows([]))).toBe('EMPTY_FILE');
    expect(code(() => parseItemsRows([{ line: 1, cells: ['barcode', 'name'] }]))).toBe(
      'EMPTY_FILE',
    );
    expect(
      code(() =>
        parseItemsRows([
          { line: 1, cells: ['barcode'] },
          { line: 2, cells: ['1'] },
        ]),
      ),
    ).toBe('MISSING_COLUMNS');
  });
});
