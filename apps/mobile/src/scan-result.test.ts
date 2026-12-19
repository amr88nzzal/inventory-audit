import { describe, expect, it } from 'vitest';
import { IDLE_OUTCOME, outcomeFor, stepQty } from './scan-result';

describe('outcomeFor', () => {
  it('found → green with the item name and the barcode', () => {
    expect(outcomeFor({ kind: 'found', name: 'حليب' }, '629')).toEqual({
      tone: 'success',
      title: 'حليب',
      detail: 'سُجّل · 629',
    });
  });
  it('found in a recount adds the round', () => {
    expect(outcomeFor({ kind: 'found', name: 'حليب' }, '629', 2).detail).toBe(
      'سُجّل · 629 · إعادة عدّ، الجولة 2',
    );
  });
  it('a recount round of 0 is still shown (not treated as missing)', () => {
    expect(outcomeFor({ kind: 'found', name: 'x' }, '1', 0).detail).toContain('الجولة 0');
  });
  it('unknown → red; offline → orange', () => {
    expect(outcomeFor({ kind: 'unknown' }, '777')).toEqual({
      tone: 'error',
      title: 'باركود غير معرّف',
      detail: '777',
    });
    expect(outcomeFor({ kind: 'offline' }, '777').tone).toBe('warning');
  });
  it('idle outcome is neutral', () => {
    expect(IDLE_OUTCOME.tone).toBe('idle');
  });
});

describe('stepQty', () => {
  it('increments and decrements by one', () => {
    expect(stepQty('1', 1)).toBe('2');
    expect(stepQty('5', -1)).toBe('4');
  });
  it('never goes below 1', () => {
    expect(stepQty('1', -1)).toBe('1');
    expect(stepQty('0.5', -1)).toBe('1');
  });
  it('keeps fractions without float noise and accepts Arabic digits', () => {
    expect(stepQty('1.1', 1)).toBe('2.1');
    expect(stepQty('٣', 1)).toBe('4');
    expect(stepQty('0.1', 1)).toBe('1.1');
    expect(stepQty('0.118', 1)).toBe('1.118');
    expect(stepQty('0.333333', 1)).toBe('1.333333');
  });
  it('steps from an expression result', () => {
    expect(stepQty('6*24', 1)).toBe('145');
    expect(stepQty('٦*٢٤', -1)).toBe('143');
  });
  it('an invalid text restarts from 1', () => {
    expect(stepQty('abc', 1)).toBe('2');
    expect(stepQty('', -1)).toBe('1');
  });
});

describe('outcomeFor with the task lookup', () => {
  it('shows what the user counted before, after the recount round', () => {
    const o = outcomeFor(
      { kind: 'found', name: 'شاي', mine: { quantity: '30', unit: 'علبة' } },
      '629',
      2,
    );
    expect(o.tone).toBe('success');
    expect(o.detail).toBe('سُجّل · 629 · إعادة عدّ، الجولة 2 · عددتَ منه سابقاً: 30 علبة');
  });
  it('an out-of-scope item is a red "not recorded" outcome with its name', () => {
    expect(outcomeFor({ kind: 'outOfScope', name: 'شاي' }, '629')).toEqual({
      tone: 'error',
      title: 'خارج نطاق المهمة',
      detail: 'شاي · لم يُسجَّل · 629',
    });
  });

  it('a restricted item is a warning with the barcode', () => {
    expect(outcomeFor({ kind: 'restricted' }, '629')).toEqual({
      tone: 'warning',
      title: 'الصنف قيد إعادة عدّ لمراجع آخر',
      detail: 'قد يُرفض عند المزامنة · 629',
    });
  });
});
