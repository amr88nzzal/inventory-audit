import { describe, expect, it } from 'vitest';
import { BULK_DELETE_MAX_IDS, bulkDeleteItemsSchema } from './items';

const id = '00000000-0000-7000-8000-000000000001';
const ok = (v: unknown) => bulkDeleteItemsSchema.safeParse(v).success;

describe('bulkDeleteItemsSchema', () => {
  it('accepts a list of ids up to the maximum', () => {
    expect(ok({ ids: [id] })).toBe(true);
    expect(ok({ ids: Array.from({ length: BULK_DELETE_MAX_IDS }, () => id) })).toBe(true);
    expect(BULK_DELETE_MAX_IDS).toBe(500);
  });
  it('rejects empty, oversized or non-uuid lists', () => {
    expect(ok({ ids: [] })).toBe(false);
    expect(ok({ ids: Array.from({ length: BULK_DELETE_MAX_IDS + 1 }, () => id) })).toBe(false);
    expect(ok({ ids: ['x'] })).toBe(false);
  });
  it('accepts a filter (even empty = all) only with a positive expected count', () => {
    expect(ok({ filter: {}, expectedCount: 1 })).toBe(true);
    expect(
      ok({ filter: { q: 'a', category: 'b', supplier: 'c', active: 'true' }, expectedCount: 9 }),
    ).toBe(true);
    expect(ok({ filter: {} })).toBe(false);
    expect(ok({ filter: {}, expectedCount: 0 })).toBe(false);
    expect(ok({ filter: {}, expectedCount: 1.5 })).toBe(false);
  });
  it('rejects unknown keys and mixed modes', () => {
    expect(ok({ filter: { companyId: id }, expectedCount: 1 })).toBe(false);
    expect(ok({ ids: [id], extra: 1 })).toBe(false);
    expect(ok({ ids: [id], filter: {}, expectedCount: 1 })).toBe(false);
    expect(ok({})).toBe(false);
  });
});
