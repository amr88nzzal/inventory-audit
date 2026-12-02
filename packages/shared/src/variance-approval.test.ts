import { describe, expect, it } from 'vitest';
import {
  approveVarianceSchema,
  createVarianceReasonSchema,
  requiresVarianceApproval,
  setVarianceThresholdSchema,
  updateVarianceReasonSchema,
} from './index';

describe('requiresVarianceApproval', () => {
  it('compares the absolute value (difference × price) strictly above the threshold', () => {
    expect(requiresVarianceApproval('-6', '10', '50')).toBe(true);
    expect(requiresVarianceApproval('6', '10', '50')).toBe(true);
    // القيمة تساوي الحد تماماً: لا يحتاج. Exactly at the threshold: no.
    expect(requiresVarianceApproval('5', '10', '50')).toBe(false);
    expect(requiresVarianceApproval('-5', '10', '50')).toBe(false);
  });
  it('is exact in decimals (no floating error)', () => {
    // 0.1 × 3 = 0.3 بالضبط. exactly 0.3.
    expect(requiresVarianceApproval('3', '0.1', '0.3')).toBe(false);
    expect(requiresVarianceApproval('3', '0.1', '0.2999')).toBe(true);
  });
  it('never requires approval without a threshold, a price or a difference', () => {
    expect(requiresVarianceApproval('100', '10', null)).toBe(false);
    expect(requiresVarianceApproval('100', null, '1')).toBe(false);
    expect(requiresVarianceApproval('0', '10', '1')).toBe(false);
  });
});

describe('variance schemas', () => {
  it('threshold: a positive decimal string or null', () => {
    expect(setVarianceThresholdSchema.safeParse({ threshold: '250.5' }).success).toBe(true);
    expect(setVarianceThresholdSchema.safeParse({ threshold: null }).success).toBe(true);
    for (const bad of ['0', '0.0000', '-1', 'abc', '1.23456', 5])
      expect(setVarianceThresholdSchema.safeParse({ threshold: bad }).success).toBe(false);
    expect(setVarianceThresholdSchema.safeParse({}).success).toBe(false);
  });
  it('reasons: a trimmed name, strict, and an update changes something', () => {
    expect(createVarianceReasonSchema.parse({ name: '  تلف  ' })).toEqual({ name: 'تلف' });
    expect(createVarianceReasonSchema.safeParse({ name: ' ' }).success).toBe(false);
    expect(createVarianceReasonSchema.safeParse({ name: 'x', companyId: 'y' }).success).toBe(false);
    expect(updateVarianceReasonSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updateVarianceReasonSchema.safeParse({ version: 1, active: false }).success).toBe(true);
  });
});

describe('approveVarianceSchema', () => {
  const id = '00000000-0000-7000-8000-000000000001';
  it('needs an item and a reason (uuids); the note is optional, trimmed and bounded', () => {
    expect(approveVarianceSchema.safeParse({ itemId: id, reasonId: id }).success).toBe(true);
    expect(approveVarianceSchema.parse({ itemId: id, reasonId: id, note: ' ok ' }).note).toBe('ok');
    expect(approveVarianceSchema.safeParse({ itemId: id }).success).toBe(false);
    expect(approveVarianceSchema.safeParse({ itemId: 'x', reasonId: id }).success).toBe(false);
    expect(approveVarianceSchema.safeParse({ itemId: id, reasonId: id, note: ' ' }).success).toBe(
      false,
    );
    expect(
      approveVarianceSchema.safeParse({ itemId: id, reasonId: id, note: 'x'.repeat(501) }).success,
    ).toBe(false);
    expect(
      approveVarianceSchema.safeParse({ itemId: id, reasonId: id, companyId: id }).success,
    ).toBe(false);
  });
});
