import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PdfError, writePdfReport, type PdfReportInput } from './pdf';

// مستخرج نص مصغّر: يقرأ xref، يفك التيارات، ويحوّل أكواد الرسوم إلى نص منطقي عبر ToUnicode.
// النص العربي يخرج بترتيب بصري (معكوس) لأن هذا ترتيب الرسم؛ pdftotext يعيد ترتيبه منطقيًا.
// Mini text extractor: reads the xref, inflates streams, maps glyph codes to logical text via
// ToUnicode. Arabic comes out in visual (reversed) order because that is the drawing order;
// pdftotext reorders it back to logical.
interface PdfObject {
  dict: string;
  stream: Buffer | null;
}

const parseObjects = (pdf: Buffer): Map<number, PdfObject> => {
  const text = pdf.toString('latin1');
  const xrefAt = text.lastIndexOf('\nxref\n');
  expect(xrefAt).toBeGreaterThan(0);
  const lines = text.slice(xrefAt + 6).split('\n');
  const count = Number(lines[0]!.split(' ')[1]);
  const objects = new Map<number, PdfObject>();
  for (let id = 1; id < count; id += 1) {
    const offset = Number(lines[id + 1]!.slice(0, 10));
    // إزاحة xref يجب أن تشير إلى بداية الكائن تمامًا. xref offset must point at the object start.
    expect(text.startsWith(`${id} 0 obj\n`, offset)).toBe(true);
    const bodyStart = offset + `${id} 0 obj\n`.length;
    const streamAt = text.indexOf('\nstream\n', bodyStart);
    const endAt = text.indexOf('\nendobj', bodyStart);
    if (streamAt !== -1 && streamAt < endAt) {
      const dict = text.slice(bodyStart, streamAt);
      const length = Number(/\/Length (\d+)/.exec(dict)![1]);
      objects.set(id, { dict, stream: pdf.subarray(streamAt + 8, streamAt + 8 + length) });
    } else {
      objects.set(id, { dict: text.slice(bodyStart, endAt), stream: null });
    }
  }
  return objects;
};

const extractText = (pdf: Buffer): { text: string; pageCount: number; mediaBox: string } => {
  const objects = parseObjects(pdf);
  // مورد الخط -> خريطة ToUnicode الخاصة به. Font resource -> its ToUnicode map.
  const toUnicodeOf = (type0Id: number): Map<number, string> => {
    const dict = objects.get(type0Id)!.dict;
    const cmapId = Number(/\/ToUnicode (\d+) 0 R/.exec(dict)![1]);
    const cmap = inflateSync(objects.get(cmapId)!.stream!).toString('ascii');
    const map = new Map<number, string>();
    for (const match of cmap.matchAll(/<([0-9a-f]{4})> <([0-9a-f]+)>/g)) {
      const logical = match[2]!
        .match(/.{4}/g)!
        .map((hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
        .join('');
      map.set(Number.parseInt(match[1]!, 16), logical);
    }
    return map;
  };
  const pageIds: number[] = [];
  let mediaBox = '';
  const fontMaps = new Map<string, Map<number, string> | null>();
  for (const [id, obj] of objects) {
    if (/\/Type \/Page[^s]/.test(obj.dict)) {
      pageIds.push(id);
      mediaBox = /\/MediaBox \[([^\]]+)\]/.exec(obj.dict)![1]!;
      for (const res of ['FA', 'FB', 'FL', 'FLB']) {
        const fontId = Number(new RegExp(`/${res} (\\d+) 0 R`).exec(obj.dict)![1]);
        fontMaps.set(res, res === 'FA' || res === 'FB' ? toUnicodeOf(fontId) : null);
      }
    }
  }
  pageIds.sort((a, b) => a - b);
  let text = '';
  for (const pageId of pageIds) {
    const contentId = Number(/\/Contents (\d+) 0 R/.exec(objects.get(pageId)!.dict)![1]);
    const content = inflateSync(objects.get(contentId)!.stream!).toString('ascii');
    for (const run of content.matchAll(/\/(FA|FB|FL|FLB) [\d.]+ Tf[^<]*<([0-9a-f]+)> Tj/g)) {
      const map = fontMaps.get(run[1]!);
      const hex = run[2]!;
      if (map) {
        for (const code of hex.match(/.{4}/g) ?? []) {
          text += map.get(Number.parseInt(code, 16)) ?? '�';
        }
      } else {
        for (const code of hex.match(/.{2}/g) ?? []) {
          text += String.fromCharCode(Number.parseInt(code, 16));
        }
      }
      text += '\n';
    }
  }
  return { text, pageCount: pageIds.length, mediaBox };
};

// النص العربي المستخرج معكوس بصريًا. Extracted Arabic is visually reversed.
const reversed = (s: string): string => [...s].reverse().join('');

const baseInput = (overrides: Partial<PdfReportInput> = {}): PdfReportInput => ({
  title: 'تقرير جرد المستودع',
  metadata: [
    { label: 'رقم المهمة', value: 'TASK-2026-041' },
    { label: 'المستودع', value: 'المستودع الرئيسي' },
  ],
  columns: [
    { header: 'الباركود', width: 1.5, dir: 'ltr', align: 'center' },
    { header: 'اسم الصنف', width: 3 },
    { header: 'الفرق', width: 1, align: 'center' },
  ],
  rows: [
    ['6281007100000', 'سكر أبيض مكرر', '-2'],
    ['ABC-1234567890', 'Coca-Cola Zero علبة', '0'],
  ],
  totals: [{ label: 'إجمالي الأصناف', value: '2', emphasis: true }],
  printedAt: '2026-12-19 18:30',
  ...overrides,
});

describe('writePdfReport', () => {
  it('ينتج PDF صالح التوقيع والبنية', () => {
    const pdf = writePdfReport(baseInput());
    expect(pdf.subarray(0, 8).toString('ascii')).toBe('%PDF-1.7');
    expect(pdf.toString('latin1').trimEnd().endsWith('%%EOF')).toBe(true);
    const { pageCount, mediaBox } = extractText(pdf);
    expect(pageCount).toBe(1);
    expect(mediaBox).toBe('0 0 595.28 841.89');
  });

  it('يحتوي العنوان وخانتي التوقيع الافتراضيتين عبر ToUnicode', () => {
    const { text } = extractText(writePdfReport(baseInput()));
    expect(text).toContain(reversed('تقرير جرد المستودع'));
    expect(text).toContain(reversed('أمين المستودع'));
    expect(text).toContain(reversed('المحاسب'));
    // «الاسم» فيها وصلة لام-ألف، والنقطتان مقطع لاتيني منفصل.
    // "الاسم" contains a lam-alef ligature; the colon is a separate Latin run.
    expect(text).toContain('مسلاا');
    expect(text).toContain(reversed('التوقيع'));
    expect(text).toContain(reversed('التاريخ'));
    // «الأصناف» فيها وصلة لام-ألف بهمزة. "الأصناف" contains a lam-alef-hamza ligature.
    expect(text).toContain('فانصلأا يلامجإ');
    expect(text).toContain(reversed('تاريخ الطباعة'));
    expect(text).toContain('2026-12-19');
    expect(text).toContain('18:30');
  });

  it('يطبع اسم الموقّع الجاهز إن مُرّر', () => {
    const { text } = extractText(
      writePdfReport(
        baseInput({
          signatures: [{ role: 'أمين المستودع', name: 'محمد الشريف' }, { role: 'المحاسب' }],
        }),
      ),
    );
    expect(text).toContain(reversed('محمد الشريف'));
  });

  it('يبقي الباركود والأرقام LTR بترتيبها', () => {
    const { text } = extractText(writePdfReport(baseInput()));
    expect(text).toContain('6281007100000');
    expect(text).toContain('ABC-1234567890');
    expect(text).toContain('-2');
    expect(text).toContain('TASK-2026-041');
    expect(text).toContain('Coca-Cola Zero');
  });

  it('لا يعيد تنسيق الأرقام الجاهزة ولا يحسب شيئًا', () => {
    const { text } = extractText(
      writePdfReport(
        baseInput({
          rows: [['1,250.50', 'صنف', 1250.5]],
          totals: [{ label: 'المجموع', value: '1,250.50 ر.س' }],
        }),
      ),
    );
    expect(text).toContain('1,250.50');
    expect(text).toContain('1250.5');
  });

  it('يتعدد الصفحات مع صفوف كثيرة ويكرر الترويسة ورقم الصفحة', () => {
    const rows = Array.from({ length: 300 }, (_, i) => [
      `6281007${String(100000 + i)}`,
      `صنف رقم ${i + 1}`,
      '0',
    ]);
    const { text, pageCount } = extractText(writePdfReport(baseInput({ rows })));
    expect(pageCount).toBeGreaterThanOrEqual(5);
    // ترويسة الجدول تتكرر في كل صفحة. Table header repeats on every page.
    expect(text.split(reversed('اسم الصنف')).length - 1).toBe(pageCount);
    expect(text).toContain(reversed('صفحة'));
    expect(text).toContain(reversed('من'));
    expect(text).toContain(String(pageCount));
  });

  it('لا ينهار مع لاتيني موسّع وعلامات تشكيل وأحرف خارج التغطية', () => {
    const { text } = extractText(
      writePdfReport(
        baseInput({
          rows: [
            ['Café-Über', 'معدود فعليًا بدقة', '٥٠٪'],
            ['☕-1', 'صنف (عبوة) [كبير]', '+5'],
            [null, '', null],
          ],
        }),
      ),
    );
    expect(text).toContain('Caf');
    expect(text).toContain('?'); // ☕ خارج التغطية / out of coverage
    expect(text).toContain('ً'); // علامة التنوين وصلت عبر ToUnicode / tanwin via ToUnicode
    expect(text).toContain('٥٠');
    expect(text).toContain('+5');
  });

  it('يعرض رسالة عند غياب الصفوف', () => {
    const { text } = extractText(writePdfReport(baseInput({ rows: [] })));
    // وصلة «لا» رسم واحد يعود حرفين منطقيين. The lam-alef glyph maps back to two logical chars.
    expect(text).toContain('تانايب دجوت لا');
  });

  it('يلفّ الخلايا الطويلة ويكسر الباركود الطويل دون انهيار', () => {
    const longNote = Array.from({ length: 400 }, () => 'ملاحظة').join(' ');
    const { pageCount } = extractText(
      writePdfReport(baseInput({ rows: [['X'.repeat(90), longNote, '0']] })),
    );
    expect(pageCount).toBeGreaterThanOrEqual(2);
  });

  it('يدعم الاتجاه الأفقي', () => {
    const { mediaBox } = extractText(writePdfReport(baseInput({ orientation: 'landscape' })));
    expect(mediaBox).toBe('0 0 841.89 595.28');
  });

  it('حتمي لنفس المدخل، وCreationDate من Date فقط', () => {
    const a = writePdfReport(baseInput());
    const b = writePdfReport(baseInput());
    expect(a.equals(b)).toBe(true);
    expect(a.toString('latin1')).not.toContain('/CreationDate');
    const dated = writePdfReport(
      baseInput({ printedAt: new Date(Date.UTC(2026, 11, 19, 18, 30)) }),
    );
    expect(dated.toString('latin1')).toContain('/CreationDate (D:20261219183000Z)');
  });

  it('يرفض المدخلات غير الصالحة بـ PdfError', () => {
    expect(() => writePdfReport(baseInput({ title: '  ' }))).toThrow(PdfError);
    expect(() => writePdfReport(baseInput({ columns: [] }))).toThrow(PdfError);
    expect(() => writePdfReport(baseInput({ columns: [{ header: 'x', width: 0 }] }))).toThrow(
      PdfError,
    );
    expect(() => writePdfReport(baseInput({ rows: [['واحدة فقط']] }))).toThrow(PdfError);
    expect(() => writePdfReport(baseInput({ rows: [['a', 'b', Number.NaN]] }))).toThrow(PdfError);
    expect(() => writePdfReport(baseInput({ printedAt: '' }))).toThrow(PdfError);
    expect(() => writePdfReport(baseInput({ signatures: [] }))).toThrow(PdfError);
  });
});
