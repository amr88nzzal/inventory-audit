import Decimal from 'decimal.js';

// معادلات كمية بسيطة (+ − × ÷ وأقواس) بلا eval: محلّل نزولي صغير ومحاسبة عشرية دقيقة.
// Simple quantity expressions (+ − × ÷ and parentheses) with no eval: a tiny recursive-descent parser and exact decimal math.

const MAX_LENGTH = 100;
const MAX_VALUE = new Decimal('99999999999999.999999');

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

// توحيد المدخل: أرقام عربية، فاصلة عشرية، رموز الضرب والقسمة، و«++» المكرّرة تصير «+».
// Normalize the input: Arabic digits, decimal separators, multiply/divide signs, and a repeated "++" becomes "+".
const normalize = (raw: string): string =>
  raw
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[٫,،]/g, '.')
    .replace(/[xX×]/g, '*')
    .replace(/÷/g, '/')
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
    if (c === '-') {
      this.pos++;
      const v = this.factor();
      return v === null ? null : v.neg();
    }
    if (c === '(') {
      this.pos++;
      const v = this.expr();
      if (v === null || this.peek() !== ')') return null;
      this.pos++;
      return v;
    }
    const m = /^\d+(\.\d+)?/.exec(this.src.slice(this.pos));
    if (!m) return null;
    this.pos += m[0].length;
    return new Decimal(m[0]);
  };
}

// يقيّم نص الكمية: رقم عادي يُعاد كما هو، والمعادلة تُحسب. null إن كان النص غير صالح أو الناتج غير موجب أو أكبر من الحد.
// Evaluates quantity text: a plain number is returned as is, an expression is computed. null if invalid, not positive, or over the limit.
export const evaluateQuantity = (raw: string): string | null => {
  if (raw.length > MAX_LENGTH) return null;
  // «1 2» ليست «12»: مسافة بين رقمين خطأ. "1 2" is not "12": a space between two digits is an error.
  if (/[\d٠-٩]\s+[\d٠-٩]/.test(raw)) return null;
  const text = normalize(raw);
  if (text === '') return null;
  const value = new Parser(text).parse();
  if (value === null || !value.isFinite()) return null;
  // الكسور حتى 6 منازل مثل مخطط الخادم. Up to 6 decimals, like the server schema.
  const rounded = value.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  if (rounded.lte(0) || rounded.gt(MAX_VALUE)) return null;
  return rounded.toFixed();
};
