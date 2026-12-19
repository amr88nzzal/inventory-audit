import { describe, expect, it } from 'vitest';
import { encodeCode128 } from './code128';

// قيم مرجعية محسوبة يدوياً من جدول الأنماط: البدء، القيم، المجموع الاختباري، الإيقاف 2331112.
// Reference values worked by hand from the pattern table: start, values, checksum, stop 2331112.
describe('encodeCode128', () => {
  it("encodes '123456' in set C (pairs 12/34/56, checksum 44)", () => {
    // checksum = (105 + 12 + 2*34 + 3*56) mod 103 = 44
    expect(encodeCode128('123456')).toEqual([
      2,
      1,
      1,
      2,
      3,
      2, // start C (105)
      1,
      1,
      2,
      2,
      3,
      2, // 12
      1,
      3,
      1,
      1,
      2,
      3, // 34
      3,
      3,
      1,
      1,
      2,
      1, // 56
      1,
      3,
      2,
      1,
      3,
      1, // checksum 44
      2,
      3,
      3,
      1,
      1,
      1,
      2, // stop
    ]);
  });

  it("encodes 'ABC' in set B (values 33/34/35, checksum 1)", () => {
    // checksum = (104 + 33 + 2*34 + 3*35) mod 103 = 1
    expect(encodeCode128('ABC')).toEqual([
      2,
      1,
      1,
      2,
      1,
      4, // start B (104)
      1,
      1,
      1,
      3,
      2,
      3, // A (33)
      1,
      3,
      1,
      1,
      2,
      3, // B (34)
      1,
      3,
      1,
      3,
      2,
      1, // C (35)
      2,
      2,
      2,
      1,
      2,
      2, // checksum 1
      2,
      3,
      3,
      1,
      1,
      1,
      2, // stop
    ]);
  });

  it('uses C only for even-length all-digit text of 4+; shorter or odd digits stay in B', () => {
    // '1234' -> C pairs 12/34, checksum (105 + 12 + 68) mod 103 = 82 -> 121241
    expect(encodeCode128('1234')).toEqual([
      2, 1, 1, 2, 3, 2, 1, 1, 2, 2, 3, 2, 1, 3, 1, 1, 2, 3, 1, 2, 1, 2, 4, 1, 2, 3, 3, 1, 1, 1, 2,
    ]);
    // '123' -> B values 17/18/19, checksum (104 + 17 + 36 + 57) mod 103 = 8 -> 132212
    expect(encodeCode128('123')).toEqual([
      2, 1, 1, 2, 1, 4, 1, 2, 3, 2, 2, 1, 2, 2, 3, 2, 1, 1, 2, 2, 1, 1, 3, 2, 1, 3, 2, 2, 1, 2, 2,
      3, 3, 1, 1, 1, 2,
    ]);
    // رقمان فقط يبقيان B رغم الزوجية. Two digits stay in B despite the even length.
    expect(encodeCode128('12').slice(0, 6)).toEqual([2, 1, 1, 2, 1, 4]);
    expect(encodeCode128('12345').slice(0, 6)).toEqual([2, 1, 1, 2, 1, 4]);
    expect(encodeCode128('1234A6').slice(0, 6)).toEqual([2, 1, 1, 2, 1, 4]);
  });

  it('covers the ASCII 32..126 edges (space is value 0, ~ is 94)', () => {
    // ' ~': values 0/94, checksum (104 + 0 + 188) mod 103 = 86 -> 411212
    expect(encodeCode128(' ~')).toEqual([
      2, 1, 1, 2, 1, 4, 2, 1, 2, 2, 2, 2, 1, 3, 1, 1, 4, 1, 4, 1, 1, 2, 1, 2, 2, 3, 3, 1, 1, 1, 2,
    ]);
  });

  it('every symbol sums to 11 modules and the stop to 13, starting with a bar', () => {
    const widths = encodeCode128('SKU-001');
    const stop = widths.slice(-7);
    const symbols = widths.slice(0, -7);
    expect(stop).toEqual([2, 3, 3, 1, 1, 1, 2]);
    expect(symbols.length % 6).toBe(0);
    for (let i = 0; i < symbols.length; i += 6)
      expect(symbols.slice(i, i + 6).reduce((a, b) => a + b, 0)).toBe(11);
  });

  it('rejects characters outside ASCII 32..126 with a clear error', () => {
    expect(() => encodeCode128('مياه')).toThrow(/ASCII 32\.\.126/);
    expect(() => encodeCode128('a\tb')).toThrow(/ASCII 32\.\.126/);
    expect(() => encodeCode128('a\x7fb')).toThrow(/ASCII 32\.\.126/);
  });
});
