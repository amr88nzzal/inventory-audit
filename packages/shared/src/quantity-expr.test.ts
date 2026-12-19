import { describe, expect, it } from 'vitest';
import { DECIMAL_PATTERN } from './units';
import { evaluateQuantity, isQuantityExpression } from './quantity-expr';

describe('evaluateQuantity', () => {
  it('returns a plain number unchanged', () => {
    expect(evaluateQuantity('5')).toBe('5');
    expect(evaluateQuantity('2.5')).toBe('2.5');
    expect(evaluateQuantity(' 12 ')).toBe('12');
  });
  it('computes the user example, including the doubled plus', () => {
    expect(evaluateQuantity('4*24+6*12')).toBe('168');
    expect(evaluateQuantity('4*24++6*12')).toBe('168');
  });
  it('respects precedence and parentheses', () => {
    expect(evaluateQuantity('2+3*4')).toBe('14');
    expect(evaluateQuantity('(2+3)*4')).toBe('20');
    expect(evaluateQuantity('100-4*5')).toBe('80');
    expect(evaluateQuantity('((1+1))*(2+2)')).toBe('8');
  });
  it('accepts x, ×, ÷, Arabic digits and decimal separators', () => {
    expect(evaluateQuantity('4x24')).toBe('96');
    expect(evaluateQuantity('٤×٦')).toBe('24');
    expect(evaluateQuantity('٩٠÷٣')).toBe('30');
    expect(evaluateQuantity('1٫5*2')).toBe('3');
    expect(evaluateQuantity('1,5+1')).toBe('2.5');
  });
  it('is exact in decimals (no 0.1+0.2 drift)', () => {
    expect(evaluateQuantity('0.1+0.2')).toBe('0.3');
    expect(evaluateQuantity('1.1*3')).toBe('3.3');
  });
  it('rounds to 6 decimals and the result always satisfies the server pattern', () => {
    expect(evaluateQuantity('1/3')).toBe('0.333333');
    expect(evaluateQuantity('2/3')).toBe('0.666667');
    for (const e of ['1/3', '7/9', '10*2.5', '99999999999999']) {
      expect(DECIMAL_PATTERN.test(evaluateQuantity(e)!)).toBe(true);
    }
  });
  it('supports unary minus inside, but the final result must be positive', () => {
    expect(evaluateQuantity('10+-3')).toBe('7');
    expect(evaluateQuantity('5-5')).toBeNull();
    expect(evaluateQuantity('3-10')).toBeNull();
    expect(evaluateQuantity('-4')).toBeNull();
    expect(evaluateQuantity('0')).toBeNull();
  });
  it('rejects malformed input, division by zero, letters and code', () => {
    for (const bad of [
      '',
      '  ',
      '4*',
      '*4',
      '(4',
      '4)',
      '()',
      '4/0',
      '4/(2-2)',
      'abc',
      '4a',
      '1e3',
      '2**3',
      '4//2',
      'alert(1)',
      '1;2',
      '1 2',
      '..5',
      '5.',
    ])
      expect(evaluateQuantity(bad), bad).toBeNull();
  });
  it('rejects too long or too large values', () => {
    expect(evaluateQuantity('1+'.repeat(60) + '1')).toBeNull();
    expect(evaluateQuantity('99999999999999*10')).toBeNull();
  });
  it('AC-05: 6*24 and ٦*٢٤ give 144; 6* and abc are rejected', () => {
    expect(evaluateQuantity('6*24')).toBe('144');
    expect(evaluateQuantity('٦*٢٤')).toBe('144');
    expect(evaluateQuantity('6*')).toBeNull();
    expect(evaluateQuantity('abc')).toBeNull();
  });
  it('accepts Persian digits and mixed digit systems', () => {
    expect(evaluateQuantity('۶*۲۴')).toBe('144');
    expect(evaluateQuantity('٦*24')).toBe('144');
    expect(evaluateQuantity('6*٢۴')).toBe('144');
    expect(evaluateQuantity('۱۲٫۵*۲')).toBe('25');
  });
  it('accepts ✕, ✖, ＊ for multiply and ／ for divide', () => {
    expect(evaluateQuantity('6✕24')).toBe('144');
    expect(evaluateQuantity('6✖24')).toBe('144');
    expect(evaluateQuantity('6＊24')).toBe('144');
    expect(evaluateQuantity('48／2')).toBe('24');
  });
  it('accepts a factor starting with a decimal point, but not a trailing one', () => {
    expect(evaluateQuantity('.5*2')).toBe('1');
    expect(evaluateQuantity('٫٥*٢')).toBe('1');
    expect(evaluateQuantity('.5')).toBe('0.5');
    expect(evaluateQuantity('2+.5')).toBe('2.5');
    expect(evaluateQuantity('5.')).toBeNull();
    expect(evaluateQuantity('5.*2')).toBeNull();
    expect(evaluateQuantity('.')).toBeNull();
  });
  it('accepts repeated unary signs like the old system', () => {
    expect(evaluateQuantity('--5')).toBe('5');
    expect(evaluateQuantity('+-5+10')).toBe('5');
    expect(evaluateQuantity('-+5+10')).toBe('5');
    expect(evaluateQuantity('+5')).toBe('5');
  });
  it('rejects a space inside a number instead of silently merging digits', () => {
    expect(evaluateQuantity('6 24')).toBeNull();
    expect(evaluateQuantity('٦ ٢٤')).toBeNull();
    expect(evaluateQuantity('۶ ۲۴')).toBeNull();
    expect(evaluateQuantity('6 .5')).toBeNull();
    // Spaces around operators stay fine.
    expect(evaluateQuantity('6 * 24')).toBe('144');
    expect(evaluateQuantity('( 2 + 3 ) * 4')).toBe('20');
  });
  it('deep nesting within the length cap returns a value, never crashes', () => {
    expect(evaluateQuantity('('.repeat(49) + '1' + ')'.repeat(49))).toBe('1');
    expect(evaluateQuantity('('.repeat(50) + '1' + ')'.repeat(49))).toBeNull();
    expect(evaluateQuantity('-'.repeat(98) + '5')).toBe('5');
    expect(evaluateQuantity('-'.repeat(99) + '5')).toBeNull();
  });
});

describe('isQuantityExpression', () => {
  it('is true only when an operator is present', () => {
    expect(isQuantityExpression('4*24')).toBe(true);
    expect(isQuantityExpression('٤×٦')).toBe(true);
    expect(isQuantityExpression('(3)')).toBe(true);
    expect(isQuantityExpression('12')).toBe(false);
    expect(isQuantityExpression('2.5')).toBe(false);
    expect(isQuantityExpression('1,5')).toBe(false);
    expect(isQuantityExpression('۶*۲۴')).toBe(true);
    expect(isQuantityExpression('6✕24')).toBe(true);
    expect(isQuantityExpression('48／2')).toBe(true);
    expect(isQuantityExpression('.5')).toBe(false);
    expect(isQuantityExpression('٫٥')).toBe(false);
  });
});
