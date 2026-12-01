import { describe, expect, it } from 'vitest';
import { formatQty, stepQty, toBase } from './count-utils';

describe('count utils', () => {
  it('formatQty trims trailing zeros and float noise', () => {
    expect(formatQty('12.000000')).toBe('12');
    expect(formatQty('2.500')).toBe('2.5');
    expect(formatQty(0.1 + 0.2)).toBe('0.3');
    expect(formatQty('abc')).toBe('abc');
  });
  it('stepQty never goes below 1, keeps fractions and recovers from junk', () => {
    expect(stepQty('1', 1)).toBe('2');
    expect(stepQty('1', -1)).toBe('1');
    expect(stepQty('2.5', 1)).toBe('3.5');
    expect(stepQty('0.118', 1)).toBe('1.118');
    expect(stepQty('', 1)).toBe('2');
    expect(stepQty('x', -1)).toBe('1');
    expect(stepQty('-4', 1)).toBe('2');
  });
  it('toBase multiplies by the unit factor and treats no unit as 1', () => {
    expect(toBase('2', '12.000000')).toBe(24);
    expect(toBase('2', null)).toBe(2);
    expect(toBase('0.5', '6')).toBe(3);
    expect(toBase('0.1', '3')).toBe(0.3);
  });
});
