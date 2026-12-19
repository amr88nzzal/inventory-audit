import { inflateRawSync } from 'node:zlib';

// قارئ وكاتب XLSX بلا أي تبعية (node:zlib فقط): كتابة ZIP مخزّن ونصوص inlineStr، وقراءة أول ورقة
// فقط من ملفات Excel الحقيقية (stored/deflate، sharedStrings/inlineStr، أرقام، boolean).
// Dependency-free XLSX reader/writer (node:zlib only): writes stored ZIP with inlineStr text,
// reads only the first sheet of real Excel files (stored/deflate, sharedStrings/inlineStr,
// numbers, booleans).

export class XlsxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XlsxError';
  }
}

export interface XlsxSheet {
  name: string;
  rows: (string | number | null)[][];
  rtl?: boolean;
  // عرض كل عمود بوحدات Excel، بترتيب الأعمدة. Column widths in Excel units, in column order.
  widths?: number[];
  // عدد الصفوف المجمّدة من الأعلى. Number of frozen rows from the top.
  freezeRows?: number;
  // مؤشرات صفوف عريضة صفرية الأساس (0 = الصف الأول). Bold row indices, 0-based (0 = first row).
  boldRows?: number[];
}

export interface XlsxTableRow {
  // رقم الصف الحقيقي في الورقة (يبدأ من 1). The true sheet row number (1-based).
  line: number;
  cells: string[];
}

// حدود أمان القراءة: مدخلات ZIP والحجم المفكوك والخلايا. Read safety limits: ZIP entries, inflated size, cells.
const MAX_ZIP_ENTRIES = 1024;
const MAX_ENTRY_UNCOMPRESSED = 64 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED = 128 * 1024 * 1024;
const MAX_CELLS = 2_000_000;
const MAX_ROW = 1_048_576;
const MAX_COL = 16_384;

// ---------- أدوات مشتركة / shared helpers ----------

const CRC_TABLE: readonly number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();

const crc32 = (buf: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of buf) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

// يحذف الأحرف غير الصالحة في XML 1.0 (تحكم، FFFE/FFFF، بدائل وحيدة). Drops characters invalid in XML 1.0 (controls, FFFE/FFFF, lone surrogates).
const sanitizeXmlText = (text: string): string => {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      (code >= 0x10000 && code <= 0x10ffff)
    )
      out += ch;
  }
  return out;
};

const escapeXml = (text: string, attribute: boolean): string =>
  sanitizeXmlText(text).replace(/[&<>"'\t\n\r]/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return attribute ? '&quot;' : ch;
      case "'":
        return attribute ? '&apos;' : ch;
      case '\r':
        return '&#xD;';
      case '\n':
        return attribute ? '&#xA;' : ch;
      case '\t':
        return attribute ? '&#x9;' : ch;
      default:
        return ch;
    }
  });
const escapeXmlText = (text: string): string => escapeXml(text, false);
const escapeXmlAttr = (text: string): string => escapeXml(text, true);

// حروف العمود من مؤشر صفري الأساس: 0=A و26=AA. Column letters from a 0-based index: 0=A, 26=AA.
const columnLetters = (index: number): string => {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
};

// ---------- الكتابة / writing ----------

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

const STYLES_XML =
  XML_DECL +
  `<styleSheet xmlns="${MAIN_NS}">` +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border/></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

const validateSheetName = (raw: string): string => {
  const name = sanitizeXmlText(raw);
  if (name === '' || [...name].length > 31)
    throw new XlsxError(`Sheet name must be 1..31 characters: ${JSON.stringify(raw)}`);
  if (/[\\/:*?[\]]/.test(name) || name.startsWith("'") || name.endsWith("'"))
    throw new XlsxError(`Sheet name contains forbidden characters: ${JSON.stringify(raw)}`);
  return name;
};

const sheetXml = (sheet: XlsxSheet): string => {
  const freeze = sheet.freezeRows ?? 0;
  if (!Number.isInteger(freeze) || freeze < 0)
    throw new XlsxError('freezeRows must be a non-negative integer');
  const bold = new Set<number>();
  for (const r of sheet.boldRows ?? []) {
    if (!Number.isInteger(r) || r < 0)
      throw new XlsxError('boldRows must be non-negative 0-based row indices');
    bold.add(r);
  }
  const widths = sheet.widths ?? [];
  for (const w of widths)
    if (!Number.isFinite(w) || w <= 0 || w > 255)
      throw new XlsxError('Column widths must be finite numbers in (0, 255]');

  const maxCols = sheet.rows.reduce((m, r) => Math.max(m, r.length), 0);
  const dimension =
    sheet.rows.length > 0 && maxCols > 0
      ? `A1:${columnLetters(maxCols - 1)}${sheet.rows.length}`
      : 'A1';
  const pane =
    freeze > 0
      ? `<pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" activePane="bottomLeft" state="frozen"/>` +
        `<selection pane="bottomLeft" activeCell="A${freeze + 1}" sqref="A${freeze + 1}"/>`
      : '';
  const viewAttrs = `workbookViewId="0"${sheet.rtl ? ' rightToLeft="1"' : ''}`;
  const sheetViews = `<sheetViews><sheetView ${viewAttrs}>${pane}</sheetView></sheetViews>`;
  const cols =
    widths.length > 0
      ? `<cols>${widths
          .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
          .join('')}</cols>`
      : '';

  const rowsXml = sheet.rows
    .map((row, r) => {
      const style = bold.has(r) ? ' s="1"' : '';
      const cells = row
        .map((cell, c) => {
          if (cell === null || cell === undefined) return '';
          const ref = `${columnLetters(c)}${r + 1}`;
          if (typeof cell === 'number') {
            if (!Number.isFinite(cell)) throw new XlsxError(`Cell ${ref} is not a finite number`);
            return `<c r="${ref}"${style}><v>${String(cell)}</v></c>`;
          }
          // النص دائماً inlineStr: ما يبدأ بـ = يبقى نصاً لا صيغة. Text is always inlineStr: a leading = stays text, never a formula.
          return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXmlText(cell)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');

  return (
    XML_DECL +
    `<worksheet xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">` +
    `<dimension ref="${dimension}"/>${sheetViews}${cols}<sheetData>${rowsXml}</sheetData></worksheet>`
  );
};

interface ZipWriteEntry {
  name: string;
  data: Buffer;
}

// ZIP مخزّن (بلا ضغط) بتاريخ ثابت للثبات. Stored (uncompressed) ZIP with a fixed date for determinism.
const zipStore = (entries: ZipWriteEntry[]): Buffer => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const size = entry.data.length;
    if (size >= 0xffffffff) throw new XlsxError('File too large to write as XLSX');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    // extra/comment/disk/attrs stay zero; local header offset at 42.
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + size;
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
};

export const writeXlsx = (sheets: XlsxSheet[]): Buffer => {
  if (!Array.isArray(sheets) || sheets.length === 0)
    throw new XlsxError('At least one sheet is required');
  const names = sheets.map((s) => validateSheetName(s.name));
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) throw new XlsxError(`Duplicate sheet name: ${JSON.stringify(name)}`);
    seen.add(key);
  }

  const sheetParts = sheets.map((sheet, i) => ({
    name: `xl/worksheets/sheet${i + 1}.xml`,
    data: Buffer.from(sheetXml(sheet), 'utf8'),
  }));
  const contentTypes =
    XML_DECL +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    sheetParts
      .map(
        (p) =>
          `<Override PartName="/${p.name}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join('') +
    '</Types>';
  const rootRels =
    XML_DECL +
    `<Relationships xmlns="${PKG_REL_NS}">` +
    `<Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/>` +
    '</Relationships>';
  const workbook =
    XML_DECL +
    `<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets>` +
    names
      .map(
        (name, i) => `<sheet name="${escapeXmlAttr(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
      )
      .join('') +
    '</sheets></workbook>';
  const workbookRels =
    XML_DECL +
    `<Relationships xmlns="${PKG_REL_NS}">` +
    sheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join('') +
    `<Relationship Id="rId${sheets.length + 1}" Type="${REL_NS}/styles" Target="styles.xml"/>` +
    '</Relationships>';

  return zipStore([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(STYLES_XML, 'utf8') },
    ...sheetParts,
  ]);
};

// ---------- القراءة / reading ----------

interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

const normalizePartName = (name: string): string => name.replace(/\\/g, '/').replace(/^\.?\//, '');

const parseZipDirectory = (buf: Buffer): Map<string, ZipEntry> => {
  const notXlsx = (): XlsxError => new XlsxError('Not an XLSX file (no ZIP directory found)');
  if (buf.length < 22) throw notXlsx();
  // سجل نهاية الدليل المركزي، مع تعليق اختياري. End of central directory, with an optional comment.
  let eocd = -1;
  const scanFloor = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= scanFloor; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw notXlsx();
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const entriesOnDisk = buf.readUInt16LE(eocd + 8);
  const entriesTotal = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entriesTotal === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
    throw new XlsxError('ZIP64 XLSX files are not supported');
  if (disk !== 0 || cdDisk !== 0 || entriesOnDisk !== entriesTotal)
    throw new XlsxError('Multi-disk ZIP XLSX files are not supported');
  if (entriesTotal > MAX_ZIP_ENTRIES)
    throw new XlsxError(`XLSX has too many ZIP entries (max ${MAX_ZIP_ENTRIES})`);
  if (cdOffset + cdSize > buf.length)
    throw new XlsxError('Corrupt XLSX: ZIP directory out of bounds');

  const entries = new Map<string, ZipEntry>();
  let totalUncompressed = 0;
  let pos = cdOffset;
  for (let i = 0; i < entriesTotal; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50)
      throw new XlsxError('Corrupt XLSX: bad ZIP central directory');
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const diskStart = buf.readUInt16LE(pos + 34);
    const localOffset = buf.readUInt32LE(pos + 42);
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    )
      throw new XlsxError('ZIP64 XLSX files are not supported');
    if (diskStart !== 0) throw new XlsxError('Multi-disk ZIP XLSX files are not supported');
    if (flags & 0x0001) throw new XlsxError('Encrypted XLSX files are not supported');
    if (method !== 0 && method !== 8)
      throw new XlsxError(`Unsupported ZIP compression method ${method} in XLSX`);
    if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED)
      throw new XlsxError('XLSX entry is too large when decompressed');
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED)
      throw new XlsxError('XLSX is too large when decompressed');
    const nameStart = pos + 46;
    if (nameStart + nameLen + extraLen + commentLen > buf.length)
      throw new XlsxError('Corrupt XLSX: ZIP entry name out of bounds');
    const name = normalizePartName(buf.toString('utf8', nameStart, nameStart + nameLen));
    if (!entries.has(name))
      entries.set(name, { name, method, crc, compressedSize, uncompressedSize, localOffset });
    pos = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
};

const extractEntry = (buf: Buffer, entry: ZipEntry): Buffer => {
  const at = entry.localOffset;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50)
    throw new XlsxError(`Corrupt XLSX: bad local header for ${entry.name}`);
  const dataStart = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) throw new XlsxError(`Corrupt XLSX: ${entry.name} out of bounds`);
  const compressed = buf.subarray(dataStart, dataEnd);
  let data: Buffer;
  if (entry.method === 0) {
    data = Buffer.from(compressed);
  } else {
    try {
      data = inflateRawSync(compressed, {
        maxOutputLength: Math.max(1, Math.min(entry.uncompressedSize, MAX_ENTRY_UNCOMPRESSED)),
      });
    } catch {
      throw new XlsxError(`Corrupt XLSX: cannot decompress ${entry.name}`);
    }
  }
  if (data.length !== entry.uncompressedSize)
    throw new XlsxError(`Corrupt XLSX: size mismatch for ${entry.name}`);
  if (crc32(data) !== entry.crc)
    throw new XlsxError(`Corrupt XLSX: CRC mismatch for ${entry.name}`);
  return data;
};

// ---------- XML خفيف موجّه / targeted lightweight XML ----------

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (whole, body: string) => {
    switch (body) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'amp':
        return '&';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = body.startsWith('#x')
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
        return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
    }
  });

const decodeXmlText = (raw: string): string =>
  raw
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/g)
    .map((part) => (part.startsWith('<![CDATA[') ? part.slice(9, -3) : decodeEntities(part)))
    .join('');

interface XmlElement {
  attrs: Record<string, string>;
  // null لعنصر ذاتي الإغلاق. null for a self-closing element.
  inner: string | null;
}

const parseAttrs = (tag: string): Record<string, string> => {
  const attrs: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
    attrs[m[1]!] = decodeEntities(m[2] ?? m[3] ?? '');
  return attrs;
};

// يجد عناصر باسم معيّن (ببادئة namespace اختيارية)؛ لا يدعم تعشيش الاسم نفسه، وهو غير موجود في أجزاء XLSX المقروءة.
// Finds elements by name (optional namespace prefix); same-name nesting is unsupported and does not occur in the XLSX parts read here.
const findElements = (xml: string, name: string): XmlElement[] => {
  const out: XmlElement[] = [];
  const openRe = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${name}(?=[\\s/>])`, 'g');
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(xml)) !== null) {
    // نهاية الوسم مع احترام الاقتباس داخل القيم. Tag end, respecting quotes inside values.
    let i = match.index + match[0].length;
    let quote = '';
    while (i < xml.length) {
      const ch = xml[i]!;
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      i += 1;
    }
    if (i >= xml.length) break;
    const tag = xml.slice(match.index, i + 1);
    const attrs = parseAttrs(tag);
    if (tag.endsWith('/>')) {
      out.push({ attrs, inner: null });
      openRe.lastIndex = i + 1;
      continue;
    }
    const closeRe = new RegExp(`</(?:[A-Za-z_][\\w.-]*:)?${name}\\s*>`, 'g');
    closeRe.lastIndex = i + 1;
    const close = closeRe.exec(xml);
    if (!close) break;
    out.push({ attrs, inner: xml.slice(i + 1, close.index) });
    openRe.lastIndex = close.index + close[0].length;
  }
  return out;
};

// نص si/is: يجمع مقاطع t الغنية ويتجاهل نطق rPh. Text of si/is: joins rich-text t runs, ignores rPh phonetics.
const richText = (inner: string): string => {
  const withoutPhonetics = inner.replace(
    /<(?:[A-Za-z_][\w.-]*:)?rPh(?=[\s/>])[\s\S]*?<\/(?:[A-Za-z_][\w.-]*:)?rPh\s*>/g,
    '',
  );
  return findElements(withoutPhonetics, 't')
    .map((t) => decodeXmlText(t.inner ?? ''))
    .join('');
};

const elementText = (inner: string, name: string): string | null => {
  const el = findElements(inner, name)[0];
  return el ? decodeXmlText(el.inner ?? '') : null;
};

const resolveTarget = (target: string): string => {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // يبقى كما هو. Keep as-is.
  }
  const joined = decoded.startsWith('/')
    ? decoded.slice(1)
    : decoded.startsWith('xl/')
      ? decoded
      : `xl/${decoded}`;
  const parts: string[] = [];
  for (const part of joined.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
};

export const readXlsx = (buf: Buffer): XlsxTableRow[] => {
  if (!Buffer.isBuffer(buf)) throw new XlsxError('readXlsx expects a Buffer');
  const entries = parseZipDirectory(buf);
  const part = (name: string): string | null => {
    const entry = entries.get(name);
    return entry ? extractEntry(buf, entry).toString('utf8') : null;
  };

  const workbookXml = part('xl/workbook.xml');
  if (workbookXml === null) throw new XlsxError('Not an XLSX file (xl/workbook.xml is missing)');

  // الورقة الأولى بترتيب workbook، وهدفها من العلاقات. First sheet in workbook order, target via relationships.
  let sheetPart: string | null = null;
  const firstSheet = findElements(workbookXml, 'sheet')[0];
  const relId = firstSheet?.attrs['r:id'] ?? firstSheet?.attrs['id'];
  const relsXml = part('xl/_rels/workbook.xml.rels');
  if (relsXml !== null) {
    const rels = findElements(relsXml, 'Relationship');
    const rel =
      rels.find((r) => relId !== undefined && r.attrs['Id'] === relId) ??
      rels.find((r) => (r.attrs['Type'] ?? '').endsWith('/worksheet'));
    if (rel?.attrs['Target']) sheetPart = resolveTarget(rel.attrs['Target']);
  }
  if (sheetPart === null || !entries.has(sheetPart)) {
    if (entries.has('xl/worksheets/sheet1.xml')) sheetPart = 'xl/worksheets/sheet1.xml';
    else throw new XlsxError('Corrupt XLSX: first worksheet part is missing');
  }
  const sheetXmlText = part(sheetPart)!;

  const sharedXml = part('xl/sharedStrings.xml');
  const sharedStrings: string[] =
    sharedXml === null
      ? []
      : findElements(sharedXml, 'si').map((si) => (si.inner === null ? '' : richText(si.inner)));

  const sheetData = findElements(sheetXmlText, 'sheetData')[0];
  if (!sheetData || sheetData.inner === null) return [];

  const rows: XlsxTableRow[] = [];
  let prevLine = 0;
  let cellCount = 0;
  for (const rowEl of findElements(sheetData.inner, 'row')) {
    const declared = Number.parseInt(rowEl.attrs['r'] ?? '', 10);
    const line = Number.isInteger(declared) && declared > 0 ? declared : prevLine + 1;
    if (line > MAX_ROW) throw new XlsxError(`Corrupt XLSX: row number ${line} out of range`);
    prevLine = line;
    if (rowEl.inner === null) continue;

    const cells: string[] = [];
    let prevCol = -1;
    for (const cellEl of findElements(rowEl.inner, 'c')) {
      cellCount += 1;
      if (cellCount > MAX_CELLS) throw new XlsxError('XLSX has too many cells');
      const ref = /^[A-Za-z]+/.exec(cellEl.attrs['r'] ?? '')?.[0];
      let col = prevCol + 1;
      if (ref) {
        col = 0;
        for (const ch of ref.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
        col -= 1;
      }
      if (col >= MAX_COL) throw new XlsxError('Corrupt XLSX: column out of range');
      prevCol = col;

      const inner = cellEl.inner ?? '';
      const type = cellEl.attrs['t'] ?? 'n';
      let value: string;
      if (type === 'inlineStr') {
        const is = findElements(inner, 'is')[0];
        value = is && is.inner !== null ? richText(is.inner) : '';
      } else if (type === 's') {
        const raw = (elementText(inner, 'v') ?? '').trim();
        const index = Number.parseInt(raw, 10);
        const shared = sharedStrings[index];
        if (shared === undefined)
          throw new XlsxError(`Corrupt XLSX: shared string index ${raw} out of range`);
        value = shared;
      } else if (type === 'b') {
        const raw = (elementText(inner, 'v') ?? '').trim().toLowerCase();
        value =
          raw === '1' || raw === 'true' ? 'true' : raw === '0' || raw === 'false' ? 'false' : raw;
      } else if (type === 'str' || type === 'e' || type === 'd') {
        // نتيجة صيغة نصية/خطأ/تاريخ كما هي. Formula string/error/date result as-is.
        value = elementText(inner, 'v') ?? '';
      } else {
        // رقمية (أو صيغة بقيمة مخزنة): String(n) تحفظ الصحيحة ضمن 2^53. Numeric (or formula cached value): String(n) keeps integers within 2^53 exact.
        const raw = (elementText(inner, 'v') ?? '').trim();
        if (raw === '') value = '';
        else {
          const n = Number(raw);
          if (!Number.isFinite(n))
            throw new XlsxError(`Corrupt XLSX: invalid numeric cell value ${JSON.stringify(raw)}`);
          value = String(n);
        }
      }
      while (cells.length <= col) cells.push('');
      cells[col] = value;
    }
    while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
    // الصفوف الفارغة تماماً تُتجاهل مع بقاء أرقام أسطر غيرها حقيقية. Fully empty rows are skipped; other line numbers stay true.
    if (cells.length > 0) rows.push({ line, cells });
  }
  return rows;
};
