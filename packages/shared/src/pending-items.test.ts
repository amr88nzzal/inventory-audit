import { describe, expect, it } from 'vitest';
import {
  approvePendingItemSchema,
  createPendingItemSchema,
  pendingItemListQuerySchema,
  rejectPendingItemSchema,
} from './pending-items';

describe('pending item schemas', () => {
  it('create: barcode and name required, extra keys refused, price a decimal string', () => {
    expect(createPendingItemSchema.safeParse({ barcode: '123', name: 'x' }).success).toBe(true);
    expect(createPendingItemSchema.safeParse({ name: 'x' }).success).toBe(false);
    expect(createPendingItemSchema.safeParse({ barcode: '1 2', name: 'x' }).success).toBe(false);
    expect(createPendingItemSchema.safeParse({ barcode: '1', name: 'x', price: 5 }).success).toBe(
      false,
    );
    expect(
      createPendingItemSchema.safeParse({ barcode: '1', name: 'x', companyId: 'c' }).success,
    ).toBe(false);
    expect(
      createPendingItemSchema.safeParse({ barcode: '1', name: 'x', productPhotoId: 'no' }).success,
    ).toBe(false);
  });
  it('approve and reject need a version; reject needs a non-blank reason', () => {
    expect(approvePendingItemSchema.safeParse({ version: 1 }).success).toBe(true);
    expect(approvePendingItemSchema.safeParse({ version: 1, price: null }).success).toBe(true);
    expect(approvePendingItemSchema.safeParse({}).success).toBe(false);
    expect(approvePendingItemSchema.safeParse({ version: 0 }).success).toBe(false);
    expect(rejectPendingItemSchema.safeParse({ version: 1, reason: 'x' }).success).toBe(true);
    expect(rejectPendingItemSchema.safeParse({ version: 1, reason: '   ' }).success).toBe(false);
    expect(rejectPendingItemSchema.safeParse({ version: 1 }).success).toBe(false);
  });
  it('list: status limited to the three states, pagination defaults apply', () => {
    expect(pendingItemListQuerySchema.parse({})).toMatchObject({ page: 1, pageSize: 25 });
    expect(pendingItemListQuerySchema.safeParse({ status: 'approved' }).success).toBe(true);
    expect(pendingItemListQuerySchema.safeParse({ status: 'x' }).success).toBe(false);
  });
});
