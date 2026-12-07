import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { linkBarcodeToItem, searchItems } from './item-search';

describe('searchItems', () => {
  it('does not call the server for under 2 characters', async () => {
    const get = vi.fn();
    expect(await searchItems({ get }, 'T', ' a ')).toEqual([]);
    expect(await searchItems({ get }, 'T', '')).toEqual([]);
    expect(get).not.toHaveBeenCalled();
  });
  it('trims and encodes the text, and returns the hits', async () => {
    const hits = [{ id: 'i1', barcode: '1', sku: null, name: 'حليب', baseUnit: 'pcs' }];
    const get = vi.fn().mockResolvedValue(hits);
    expect(await searchItems({ get }, 'a/b', ' حليب ')).toBe(hits);
    expect(get).toHaveBeenCalledWith(`/tasks/a/b/item-search?q=${encodeURIComponent('حليب')}`);
  });
  it('searches at exactly 2 characters', async () => {
    const get = vi.fn().mockResolvedValue([]);
    await searchItems({ get }, 'T', 'ab');
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('linkBarcodeToItem', () => {
  it('posts the alias and returns null', async () => {
    const post = vi.fn().mockResolvedValue({});
    expect(await linkBarcodeToItem({ post }, 'i1', ' 629123 ')).toBeNull();
    expect(post).toHaveBeenCalledWith('/items/i1/barcodes', { barcode: '629123' });
  });
  it('rejects an invalid barcode without calling the server', async () => {
    const post = vi.fn();
    expect(await linkBarcodeToItem({ post }, 'i1', 'a b')).toMatch(/غير صالح/);
    expect(post).not.toHaveBeenCalled();
  });
  it('maps known errors and falls back for unknown ones', async () => {
    const fail = (e: unknown) => ({ post: vi.fn().mockRejectedValue(e) });
    expect(await linkBarcodeToItem(fail(new ApiError(403, 'FORBIDDEN', 'x')), 'i', '1')).toMatch(
      /صلاحية/,
    );
    expect(
      await linkBarcodeToItem(fail(new ApiError(409, 'BARCODE_TAKEN', 'x')), 'i', '1'),
    ).toMatch(/صنف آخر/);
    expect(await linkBarcodeToItem(fail(new ApiError(500, 'BOOM', 'x')), 'i', '1')).toContain(
      'BOOM 500',
    );
    expect(await linkBarcodeToItem(fail(new Error('x')), 'i', '1')).toBe('تعذّر الربط');
  });
});
