import { describe, expect, it } from 'vitest';
import { formatQty, sessionStats, stepQty, toBase } from './count-utils';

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

describe('sessionStats', () => {
  const log = [
    { id: 'a', key: 'i1' },
    { id: 'b', key: 'i1' },
    { id: 'c', key: 'i2' },
  ];
  it('counts entries and distinct items', () => {
    expect(sessionStats(log, 0, 0)).toMatchObject({ entries: 3, items: 2 });
  });
  it('has no rate before a full minute', () => {
    expect(sessionStats(log, 0, 59_999)).toMatchObject({ minutes: 0, perHour: null });
  });
  it('computes entries per hour from whole minutes', () => {
    expect(sessionStats(log, 0, 90_000)).toMatchObject({ minutes: 1, perHour: 180 });
    expect(sessionStats(log, 0, 10 * 60_000)).toMatchObject({ minutes: 10, perHour: 18 });
  });
  it('never gives negative time when the clock is behind', () => {
    expect(sessionStats([], 5000, 1000).minutes).toBe(0);
  });
});
