import { describe, expect, it } from 'vitest';
import { hasScope, inScope, scopeListSchema } from './task-scope';

const none = { categories: null, suppliers: null };
describe('inScope', () => {
  it('no scope covers everything, even items without category or supplier', () => {
    expect(inScope(none, { category: null, supplier: null })).toBe(true);
  });
  it('category list: any value matches; a missing category does not', () => {
    const s = { categories: ['مشروبات', 'ألبان'], suppliers: null };
    expect(inScope(s, { category: 'ألبان', supplier: null })).toBe(true);
    expect(inScope(s, { category: 'لحوم', supplier: null })).toBe(false);
    expect(inScope(s, { category: null, supplier: 'x' })).toBe(false);
  });
  it('supplier list works the same way', () => {
    const s = { categories: null, suppliers: ['A'] };
    expect(inScope(s, { category: null, supplier: 'A' })).toBe(true);
    expect(inScope(s, { category: 'x', supplier: 'B' })).toBe(false);
    expect(inScope(s, { category: 'x', supplier: null })).toBe(false);
  });
  it('both lists must match (AND)', () => {
    const s = { categories: ['c'], suppliers: ['s'] };
    expect(inScope(s, { category: 'c', supplier: 's' })).toBe(true);
    expect(inScope(s, { category: 'c', supplier: 'z' })).toBe(false);
    expect(inScope(s, { category: 'z', supplier: 's' })).toBe(false);
  });
  it('is exact: no case folding or partial matches', () => {
    const s = { categories: ['Dairy'], suppliers: null };
    expect(inScope(s, { category: 'dairy', supplier: null })).toBe(false);
    expect(inScope(s, { category: 'Dairy ', supplier: null })).toBe(false);
  });
});
describe('hasScope', () => {
  it('is true when either list is set', () => {
    expect(hasScope(none)).toBe(false);
    expect(hasScope({ categories: [], suppliers: null })).toBe(true);
    expect(hasScope({ categories: null, suppliers: ['a'] })).toBe(true);
  });
});
describe('scopeListSchema', () => {
  it('trims, rejects empty, duplicates and too many values', () => {
    expect(scopeListSchema.parse([' a '])).toEqual(['a']);
    expect(scopeListSchema.safeParse([]).success).toBe(false);
    expect(scopeListSchema.safeParse(['a', 'a']).success).toBe(false);
    expect(scopeListSchema.safeParse(['']).success).toBe(false);
    expect(scopeListSchema.safeParse(Array.from({ length: 51 }, (_, i) => `v${i}`)).success).toBe(
      false,
    );
    expect(scopeListSchema.safeParse(Array.from({ length: 50 }, (_, i) => `v${i}`)).success).toBe(
      true,
    );
  });
});
