import { describe, expect, it } from 'vitest';
import {
  approvePendingItemSchema,
  createPendingItemSchema,
  linkPendingItemSchema,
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

describe('pending context schemas (phase 5)', () => {
  const uuid = '00000000-0000-7000-8000-000000000001';
  it('create accepts quantity/unit/task/location/supplier/category/account context', () => {
    const ok = createPendingItemSchema.safeParse({
      barcode: '123',
      name: 'x',
      quantity: '2.5',
      unitName: 'صندوق',
      taskId: uuid,
      locationId: uuid,
      supplier: 'مورد',
      category: 'فئة',
      accountNo: 'ACC-1',
    });
    expect(ok.success).toBe(true);
  });
  it('quantity must be a positive decimal string', () => {
    for (const quantity of ['0', '-1', 'abc', 5, '1.1234567'])
      expect(
        createPendingItemSchema.safeParse({ barcode: '1', name: 'x', quantity }).success,
        String(quantity),
      ).toBe(false);
    expect(
      createPendingItemSchema.safeParse({ barcode: '1', name: 'x', quantity: '0.001' }).success,
    ).toBe(true);
  });
  it('task and location ids must be uuids; context text is trimmed and bounded', () => {
    expect(
      createPendingItemSchema.safeParse({ barcode: '1', name: 'x', taskId: 'no' }).success,
    ).toBe(false);
    expect(
      createPendingItemSchema.safeParse({ barcode: '1', name: 'x', locationId: 'no' }).success,
    ).toBe(false);
    expect(
      createPendingItemSchema.safeParse({ barcode: '1', name: 'x', supplier: '  ' }).success,
    ).toBe(false);
  });
  it('approve accepts optional baseUnit and accountNo', () => {
    expect(
      approvePendingItemSchema.safeParse({ version: 1, baseUnit: 'كيلو', accountNo: 'A-1' })
        .success,
    ).toBe(true);
    expect(approvePendingItemSchema.safeParse({ version: 1, baseUnit: '' }).success).toBe(false);
  });
  it('link accepts an optional pack unit with a factor greater than 1', () => {
    const base = { version: 1, itemId: uuid };
    expect(linkPendingItemSchema.safeParse(base).success).toBe(true);
    expect(
      linkPendingItemSchema.safeParse({ ...base, asPackUnit: { name: 'صندوق', factor: '24' } })
        .success,
    ).toBe(true);
    for (const asPackUnit of [
      { name: 'صندوق', factor: '1' },
      { name: 'صندوق', factor: '0.5' },
      { name: '', factor: '24' },
      { name: 'صندوق' },
      { name: 'صندوق', factor: '24', barcode: 'x' },
    ])
      expect(linkPendingItemSchema.safeParse({ ...base, asPackUnit }).success).toBe(false);
  });
});
