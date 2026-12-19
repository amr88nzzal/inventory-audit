import Decimal from 'decimal.js';

// معادلات كمية بسيطة (+ − × ÷ وأقواس) بلا eval: محلّل نزولي صغير ومحاسبة عشرية دقيقة.
// Simple quantity expressions (+ − × ÷ and parentheses) with no eval: a tiny recursive-descent parser and exact decimal math.

// حد الطول يحدّ أيضاً عمق الأقواس/الإشارات المتداخلة فلا ينهار المحلّل (عيب القديم بلا حدود).
// The length cap also bounds nested parentheses/signs, so the parser cannot stack-overflow
// (the old system had no limits).
const MAX_LENGTH = 100;
const MAX_VALUE = new Decimal('99999999999999.999999');

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

// توحيد المدخل: أرقام عربية وفارسية (وخلطها)، فاصلة عشرية، رموز الضرب والقسمة، و«++» المكرّرة تصير «+».
// الحروف لا تُحذف صامتاً كما في النظام القديم (1e3 كانت 13) بل يرفضها المحلّل.
// Normalize the input: Arabic and Persian digits (mixed freely), decimal separators, multiply/divide
// signs, and a repeated "++" becomes "+". Letters are never silently dropped (the old system turned
// 1e3 into 13); the parser rejects them instead.
const normalize = (raw: string): string =>
  raw
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
    .replace(/[٫,،]/g, '.')
    .replace(/[xX×✕✖＊]/g, '*')
    .replace(/[÷／]/g, '/')
    .replace(/[−–]/g, '-')
    .replace(/\s+/g, '')
    .replace(/\++/g, '+');

// هل النص معادلة (فيه عملية) لا رقماً عادياً؟ Is the text an expression (has an operator) rather than a plain number?
export const isQuantityExpression = (raw: string): boolean => /[+\-*/()]/.test(normalize(raw));

class Parser {
  private pos = 0;
  constructor(private readonly src: string) {}

  parse = (): Decimal | null => {
    const v = this.expr();
    return v !== null && this.pos === this.src.length ? v : null;
  };

  private peek = (): string => this.src[this.pos] ?? '';

  private expr = (): Decimal | null => {
    let left = this.term();
    while (left !== null && (this.peek() === '+' || this.peek() === '-')) {
      const op = this.src[this.pos++];
      const right = this.term();
      if (right === null) return null;
      left = op === '+' ? left.plus(right) : left.minus(right);
    }
    return left;
  };

  private term = (): Decimal | null => {
    let left = this.factor();
    while (left !== null && (this.peek() === '*' || this.peek() === '/')) {
      const op = this.src[this.pos++];
      const right = this.factor();
      if (right === null) return null;
      if (op === '/' && right.isZero()) return null;
      left = op === '*' ? left.times(right) : left.div(right);
    }
    return left;
  };

  private factor = (): Decimal | null => {
    const c = this.peek();
    // إشارة أحادية متكررة كما في القديم: --5 و+-5 و-+5. Repeated unary signs, as in the old system.
    if (c === '-' || c === '+') {
      this.pos++;
      const v = this.factor();
      return v === null ? null : c === '-' ? v.neg() : v;
    }
    if (c === '(') {
      this.pos++;
      const v = this.expr();
      if (v === null || this.peek() !== ')') return null;
      this.pos++;
      return v;
    }
    // عامل يبدأ بنقطة عشرية مقبول (.5 و٫٥)، أما 5. فمرفوضة: النقطة تبقى بلا استهلاك فيفشل التحليل كله.
    // A factor may start with a decimal point (.5); "5." stays rejected: the dot is left unconsumed and the parse fails.
    const m = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(this.src.slice(this.pos));
    if (!m) return null;
    this.pos += m[0].length;
    return new Decimal(m[0]);
  };
}

// يقيّم نص الكمية: رقم عادي يُعاد كما هو، والمعادلة تُحسب. null إن كان النص غير صالح أو الناتج غير موجب أو أكبر من الحد.
// Evaluates quantity text: a plain number is returned as is, an expression is computed. null if invalid, not positive, or over the limit.
export const evaluateQuantity = (raw: string): string | null => {
  if (raw.length > MAX_LENGTH) return null;
  // «6 24» ليست «624» (عيب القديم) و«6 .5» ليست «6.5»: مسافة داخل العدد خطأ، أما حول العمليات فمقبولة.
  // "6 24" is not "624" (the old defect) and "6 .5" is not "6.5": a space inside a number is an
  // error; spaces around operators are fine.
  if (/[\d٠-٩۰-۹.٫,،]\s+[\d٠-٩۰-۹.٫,،]/.test(raw)) return null;
  const text = normalize(raw);
  if (text === '') return null;
  const value = new Parser(text).parse();
  if (value === null || !value.isFinite()) return null;
  // تقريب حتى 6 منازل مثل مخطط الخادم (DECIMAL_PATTERN)؛ فرق مقصود عن تقريب القديم 4 منازل.
  // Rounded to 6 decimals like the server schema (DECIMAL_PATTERN); an intentional difference
  // from the old system's 4-decimal rounding.
  const rounded = value.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  if (rounded.lte(0) || rounded.gt(MAX_VALUE)) return null;
  return rounded.toFixed();
};
