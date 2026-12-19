import { describe, expect, it } from 'vitest';
import {
  hasScope,
  inScope,
  locationInScope,
  scopeIdListSchema,
  scopeListSchema,
} from './task-scope';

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

describe('item list scope (phase 5)', () => {
  const item = { id: 'item-1', category: null, supplier: null };
  it('absent, null or empty item list means no restriction', () => {
    expect(inScope({ categories: null, suppliers: null }, item)).toBe(true);
    expect(inScope({ categories: null, suppliers: null, itemIds: null }, item)).toBe(true);
    expect(inScope({ categories: null, suppliers: null, itemIds: [] }, item)).toBe(true);
    expect(hasScope({ categories: null, suppliers: null, itemIds: [] })).toBe(false);
  });
  it('a listed item passes, an unlisted or id-less one does not', () => {
    const s = { categories: null, suppliers: null, itemIds: ['item-1', 'item-2'] };
    expect(inScope(s, item)).toBe(true);
    expect(inScope(s, { ...item, id: 'item-3' })).toBe(false);
    expect(inScope(s, { category: null, supplier: null })).toBe(false);
    expect(inScope(s, { ...item, id: null })).toBe(false);
    expect(hasScope(s)).toBe(true);
  });
  it('item list combines with category and supplier (AND)', () => {
    const s = { categories: ['ألبان'], suppliers: null, itemIds: ['item-1'] };
    expect(inScope(s, { ...item, category: 'ألبان' })).toBe(true);
    expect(inScope(s, { ...item, category: 'لحوم' })).toBe(false);
    expect(inScope(s, { id: 'item-9', category: 'ألبان', supplier: null })).toBe(false);
  });
});

describe('locationInScope (phase 5)', () => {
  it('empty or absent list means no restriction, even without a location', () => {
    expect(locationInScope(undefined, null)).toBe(true);
    expect(locationInScope(null, undefined)).toBe(true);
    expect(locationInScope([], null)).toBe(true);
    expect(locationInScope([], 'loc-1')).toBe(true);
  });
  it('with a restriction, no location or an outside location is out of scope', () => {
    expect(locationInScope(['loc-1'], 'loc-1')).toBe(true);
    expect(locationInScope(['loc-1'], 'loc-2')).toBe(false);
    expect(locationInScope(['loc-1'], null)).toBe(false);
    expect(locationInScope(['loc-1'], undefined)).toBe(false);
  });
});

describe('scopeIdListSchema (phase 5)', () => {
  const uuid = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
  it('accepts empty and up to 500 unique uuids; rejects duplicates, non-uuids and more', () => {
    expect(scopeIdListSchema.safeParse([]).success).toBe(true);
    expect(scopeIdListSchema.safeParse([uuid(1), uuid(2)]).success).toBe(true);
    expect(scopeIdListSchema.safeParse([uuid(1), uuid(1)]).success).toBe(false);
    expect(scopeIdListSchema.safeParse(['nope']).success).toBe(false);
    expect(
      scopeIdListSchema.safeParse(Array.from({ length: 501 }, (_, i) => uuid(i + 1))).success,
    ).toBe(false);
    expect(
      scopeIdListSchema.safeParse(Array.from({ length: 500 }, (_, i) => uuid(i + 1))).success,
    ).toBe(true);
  });
});
