// ترميز Code 128 لملصقات الباركود: عروض الشرائط والفراغات بالتناوب بدءاً بشريط، شاملةً البدء
// والمجموع الاختباري والإيقاف، وبلا مناطق هادئة (يضيفها الرسم). اختيار تلقائي بسيط ومتوقع:
// نص كله أرقام وطوله زوجي و>= 4 يستخدم المجموعة C (زوج أرقام لكل رمز)، وإلا المجموعة B.
// Code 128 encoding for barcode labels: alternating bar/space widths starting with a bar,
// including start, checksum and stop, without quiet zones (the renderer adds those).
// Simple predictable auto-selection: all digits, even length, >= 4 uses set C (a digit pair
// per symbol), otherwise set B. Supported characters are ASCII 32..126.

// أنماط العروض للرموز 0..106 (كل رمز 6 عروض مجموعها 11، والإيقاف 7 عروض مجموعها 13).
// Width patterns for symbols 0..106 (each 6 widths summing to 11; stop has 7 summing to 13).
const PATTERNS: readonly string[] = [
  '212222',
  '222122',
  '222221',
  '121223',
  '121322',
  '131222',
  '122213',
  '122312',
  '132212',
  '221213',
  '221312',
  '231212',
  '112232',
  '122132',
  '122231',
  '113222',
  '123122',
  '123221',
  '223211',
  '221132',
  '221231',
  '213212',
  '223112',
  '312131',
  '311222',
  '321122',
  '321221',
  '312212',
  '322112',
  '322211',
  '212123',
  '212321',
  '232121',
  '111323',
  '131123',
  '131321',
  '112313',
  '132113',
  '132311',
  '211313',
  '231113',
  '231311',
  '112133',
  '112331',
  '132131',
  '113123',
  '113321',
  '133121',
  '313121',
  '211331',
  '231131',
  '213113',
  '213311',
  '213131',
  '311123',
  '311321',
  '331121',
  '312113',
  '312311',
  '332111',
  '314111',
  '221411',
  '431111',
  '111224',
  '111422',
  '121124',
  '121421',
  '141122',
  '141221',
  '112214',
  '112412',
  '122114',
  '122411',
  '142112',
  '142211',
  '241211',
  '221114',
  '413111',
  '241112',
  '134111',
  '111242',
  '121142',
  '121241',
  '114212',
  '124112',
  '124211',
  '411212',
  '421112',
  '421211',
  '212141',
  '214121',
  '412121',
  '111143',
  '111341',
  '131141',
  '114113',
  '114311',
  '411113',
  '411311',
  '113141',
  '114131',
  '311141',
  '411131',
  '211412',
  '211214',
  '211232',
  '2331112',
];

const START_B = 104;
const START_C = 105;
const STOP = 106;

// يعيد عروض الوحدات (شريط، فراغ، شريط، ...) ليرسمها أي عارض بضربها في عرض الوحدة.
// Returns unit widths (bar, space, bar, ...) for any renderer to scale by its module width.
export const encodeCode128 = (text: string): number[] => {
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 32 || code > 126)
      throw new Error(
        `Code 128 supports ASCII 32..126 only; unsupported character ${JSON.stringify(ch)} (U+${code
          .toString(16)
          .toUpperCase()
          .padStart(4, '0')})`,
      );
  }
  const useC = text.length >= 4 && text.length % 2 === 0 && /^[0-9]+$/.test(text);
  const start = useC ? START_C : START_B;
  const values: number[] = [];
  if (useC) {
    for (let i = 0; i < text.length; i += 2) values.push(Number(text.slice(i, i + 2)));
  } else {
    // في B قيمة الحرف = رمزه ناقص 32 (المسافة 0 و~ هي 94). In B a character's value is its code minus 32 (space is 0, ~ is 94).
    for (const ch of text) values.push(ch.charCodeAt(0) - 32);
  }
  // المجموع الاختباري: البدء + مجموع القيم مضروبة في مواضعها (من 1)، باقي القسمة على 103.
  // Checksum: start plus each value weighted by its 1-based position, modulo 103.
  const checksum = (start + values.reduce((sum, v, i) => sum + v * (i + 1), 0)) % 103;
  return [start, ...values, checksum, STOP].flatMap((v) => [...PATTERNS[v]!].map((d) => Number(d)));
};
