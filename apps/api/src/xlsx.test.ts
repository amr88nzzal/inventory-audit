import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readXlsx, writeXlsx, XlsxError } from './xlsx';

// باني ZIP صغير للعيّنات اليدوية (deflate/sharedStrings) التي لا ينتجها كاتبنا.
// A small ZIP builder for hand-made fixtures (deflate/sharedStrings) our writer does not produce.
const crc32 = (buf: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const buildZip = (entries: { name: string; data: string; method?: 0 | 8 }[]): Buffer => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = Buffer.from(entry.data, 'utf8');
    const method = entry.method ?? 0;
    const stored = method === 8 ? deflateRawSync(raw) : raw;
    const name = Buffer.from(entry.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + stored.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(
    centrals.reduce((s, b) => s + b.length, 0),
    12,
  );
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
};

describe('writeXlsx/readXlsx round trip', () => {
  it('Arabic RTL sheet with freeze, widths and a bold header row', () => {
    const buf = writeXlsx([
      {
        name: 'الأصناف',
        rtl: true,
        freezeRows: 1,
        boldRows: [0],
        widths: [18, 30, 12],
        rows: [
          ['الباركود', 'الاسم', 'الرصيد النظري'],
          ['6281000000011', 'مياه 330 مل', 240],
          ['00628100000028', 'عصير', 36.5],
        ],
      },
      { name: 'الأرصدة', rows: [['x']] },
    ]);
    const raw = buf.toString('utf8');
    expect(raw).toContain('rightToLeft="1"');
    expect(raw).toContain('ySplit="1"');
    expect(raw).toContain('customWidth="1"');
    expect(raw).toContain('الأرصدة');
    // القراءة أول ورقة فقط، والباركود الطويل نص كما هو. Read is first sheet only; the long barcode stays text.
    expect(readXlsx(buf)).toEqual([
      { line: 1, cells: ['الباركود', 'الاسم', 'الرصيد النظري'] },
      { line: 2, cells: ['6281000000011', 'مياه 330 مل', '240'] },
      { line: 3, cells: ['00628100000028', 'عصير', '36.5'] },
    ]);
  });

  it('text starting with = stays text, numbers stay numeric and exact within 2^53', () => {
    const buf = writeXlsx([
      {
        name: 'S',
        rows: [
          ['=SUM(A1:A2)', '+cmd', 0, 9007199254740991, -12.25],
          [null, 'gap', null, null, 'end'],
          [null, null, null],
          ['after-empty'],
        ],
      },
    ]);
    expect(buf.toString('utf8')).not.toContain('<f>');
    expect(readXlsx(buf)).toEqual([
      { line: 1, cells: ['=SUM(A1:A2)', '+cmd', '0', '9007199254740991', '-12.25'] },
      { line: 2, cells: ['', 'gap', '', '', 'end'] },
      { line: 4, cells: ['after-empty'] },
    ]);
  });

  it('escapes XML and strips control characters invalid in XML', () => {
    const buf = writeXlsx([
      { name: 'S', rows: [['a<b>&"c\'d', 'x\x00\x07y\x1fz', 'سطر\nجديد\tو\rعودة']] },
    ]);
    expect(readXlsx(buf)).toEqual([
      { line: 1, cells: ['a<b>&"c\'d', 'xyz', 'سطر\nجديد\tو\rعودة'] },
    ]);
  });

  it('rejects bad sheet names, duplicates and invalid options', () => {
    expect(() => writeXlsx([])).toThrow(XlsxError);
    expect(() => writeXlsx([{ name: 'ا'.repeat(32), rows: [] }])).toThrow(XlsxError);
    expect(() => writeXlsx([{ name: 'a/b', rows: [] }])).toThrow(XlsxError);
    expect(() =>
      writeXlsx([
        { name: 'Data', rows: [] },
        { name: 'data', rows: [] },
      ]),
    ).toThrow(XlsxError);
    expect(() => writeXlsx([{ name: 'S', rows: [[Number.NaN]] }])).toThrow(XlsxError);
    expect(() => writeXlsx([{ name: 'S', rows: [], widths: [0] }])).toThrow(XlsxError);
    expect(() => writeXlsx([{ name: 'S', rows: [], freezeRows: -1 }])).toThrow(XlsxError);
    expect(() => writeXlsx([{ name: 'S', rows: [], boldRows: [-1] }])).toThrow(XlsxError);
    // 31 حرفاً عربياً مقبولة. 31 Arabic characters are accepted.
    expect(() => writeXlsx([{ name: 'ا'.repeat(31), rows: [['x']] }])).not.toThrow();
  });
});

describe('readXlsx on Excel-style parts', () => {
  const fixture = (): Buffer =>
    buildZip([
      {
        name: 'xl/workbook.xml',
        data:
          '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets><sheet name="الأصناف" sheetId="1" r:id="rId7"/></sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data:
          '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: 'xl/sharedStrings.xml',
        method: 8,
        data:
          '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3">' +
          '<si><r><t>مياه </t></r><r><t>330 مل</t></r><rPh sb="0" eb="1"><t>ignore</t></rPh></si>' +
          '<si><t>الباركود</t></si><si/></sst>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        method: 8,
        data:
          '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
          '<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1" t="inlineStr"><is><t>الاسم</t></is></c><c r="C1" t="s"><v>0</v></c></row>' +
          '<row r="2"><c r="A2" s="1"/></row>' +
          '<row r="5"><c r="A5"><v>9007199254740991</v></c><c r="B5" t="b"><v>1</v></c>' +
          '<c r="C5"><f>1+2</f><v>3</v></c><c r="E5" t="str"><v>نص صيغة</v></c><c r="F5" t="e"><v>#DIV/0!</v></c></row>' +
          '<row r="6"><c r="B6" t="b"><v>0</v></c></row>' +
          '</sheetData></worksheet>',
      },
    ]);

  it('reads deflate, sharedStrings rich text, boolean, formula cache; keeps true lines', () => {
    expect(readXlsx(fixture())).toEqual([
      { line: 1, cells: ['الباركود', 'الاسم', 'مياه 330 مل'] },
      { line: 5, cells: ['9007199254740991', 'true', '3', '', 'نص صيغة', '#DIV/0!'] },
      { line: 6, cells: ['', 'false'] },
    ]);
  });

  it('rejects non-XLSX, truncated and corrupted files with XlsxError', () => {
    expect(() => readXlsx(Buffer.from('hello, this is not a zip file at all'))).toThrow(XlsxError);
    expect(() => readXlsx(Buffer.alloc(0))).toThrow(XlsxError);
    const good = writeXlsx([{ name: 'S', rows: [['مياه معدنية', 1]] }]);
    expect(() => readXlsx(good.subarray(0, good.length - 30))).toThrow(XlsxError);
    const corrupt = Buffer.from(good);
    const at = corrupt.indexOf(Buffer.from('مياه معدنية', 'utf8'));
    expect(at).toBeGreaterThan(0);
    corrupt[at] = corrupt[at]! ^ 0xff;
    expect(() => readXlsx(corrupt)).toThrow(XlsxError);
  });

  it('rejects ZIP64, encryption and unknown compression methods clearly', () => {
    const good = writeXlsx([{ name: 'S', rows: [['x']] }]);

    const zip64 = Buffer.from(good);
    zip64.writeUInt16LE(0xffff, zip64.length - 22 + 10);
    expect(() => readXlsx(zip64)).toThrow(/ZIP64/);

    const central = good.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(central).toBeGreaterThan(0);

    const encrypted = Buffer.from(good);
    encrypted.writeUInt16LE(encrypted.readUInt16LE(central + 8) | 1, central + 8);
    expect(() => readXlsx(encrypted)).toThrow(/Encrypted/);

    const method = Buffer.from(good);
    method.writeUInt16LE(99, central + 10);
    expect(() => readXlsx(method)).toThrow(/compression method 99/);
  });
});
