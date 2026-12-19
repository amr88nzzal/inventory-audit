import { describe, expect, it } from 'vitest';
import { barcodeCandidates, normalizeBarcode } from './items';
import { SCAN_BATCH_MAX, scanBatchSchema, scanEventSchema } from './scans';

const id = (n: number): string => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const count = {
  id: id(1),
  kind: 'count',
  barcode: '123',
  quantity: '2',
  scannedAt: '2026-11-27T10:00:00Z',
};

describe('scanEventSchema', () => {
  it('accepts a count and a void', () => {
    expect(scanEventSchema.safeParse(count).success).toBe(true);
    expect(
      scanEventSchema.safeParse({
        id: id(2),
        kind: 'void',
        voidsId: id(1),
        scannedAt: count.scannedAt,
      }).success,
    ).toBe(true);
  });
  it('rejects zero/negative/over-precise quantities and whitespace barcodes', () => {
    for (const quantity of ['0', '0.000', '-1', '1.1234567', '1e3'])
      expect(scanEventSchema.safeParse({ ...count, quantity }).success, quantity).toBe(false);
    expect(scanEventSchema.safeParse({ ...count, barcode: 'a b' }).success).toBe(false);
    expect(scanEventSchema.safeParse({ ...count, barcode: 'x'.repeat(65) }).success).toBe(false);
  });
  it('strips the AIM symbology prefix (GS1-128 ]C1) so scans match stored barcodes', () => {
    expect(normalizeBarcode(']C1003404347626221')).toBe('003404347626221');
    expect(normalizeBarcode(']E06290001')).toBe('6290001');
    expect(normalizeBarcode('6290001')).toBe('6290001');
    const parsed = scanEventSchema.safeParse({ ...count, barcode: ']C1629' });
    expect(parsed.success && parsed.data.kind === 'count' && parsed.data.barcode).toBe('629');
  });
  it('barcode candidates cover GTIN padding and GS1 serial strings', () => {
    expect(barcodeCandidates('3073781197174')).toContain('03073781197174');
    expect(barcodeCandidates('03073781197174')).toContain('3073781197174');
    expect(barcodeCandidates('00340434762622111662')).toContain('00340434762622');
    expect(barcodeCandidates('0100340434762622111662')).toContain('00340434762622');
    expect(barcodeCandidates('00123')).toEqual(['00123']);
    expect(barcodeCandidates('S-PLAIN')).toEqual(['S-PLAIN']);
  });
  it('rejects unknown keys and a void carrying a quantity', () => {
    expect(scanEventSchema.safeParse({ ...count, companyId: id(9) }).success).toBe(false);
    expect(
      scanEventSchema.safeParse({
        id: id(2),
        kind: 'void',
        voidsId: id(1),
        quantity: '1',
        scannedAt: count.scannedAt,
      }).success,
    ).toBe(false);
  });
});

describe('damaged event', () => {
  const damaged = {
    id: id(3),
    kind: 'damaged',
    barcode: '6290001',
    quantity: '2',
    photoFileId: id(7),
    scannedAt: '2026-11-27T10:00:00Z',
  };
  it('requires the photo and a positive quantity', () => {
    expect(scanEventSchema.safeParse(damaged).success).toBe(true);
    const noPhoto: Record<string, unknown> = { ...damaged };
    delete noPhoto.photoFileId;
    expect(scanEventSchema.safeParse(noPhoto).success).toBe(false);
    expect(scanEventSchema.safeParse({ ...damaged, photoFileId: 'x' }).success).toBe(false);
    expect(scanEventSchema.safeParse({ ...damaged, quantity: '0' }).success).toBe(false);
  });
  it('a plain count cannot carry a photo', () => {
    expect(scanEventSchema.safeParse({ ...count, photoFileId: id(7) }).success).toBe(false);
  });
});

describe('scanBatchSchema', () => {
  it('enforces size and unique ids', () => {
    expect(scanBatchSchema.safeParse({ events: [] }).success).toBe(false);
    expect(scanBatchSchema.safeParse({ events: [count, count] }).success).toBe(false);
    const max = Array.from({ length: SCAN_BATCH_MAX }, (_, i) => ({ ...count, id: id(i + 1) }));
    expect(scanBatchSchema.safeParse({ events: max }).success).toBe(true);
    expect(scanBatchSchema.safeParse({ events: [...max, { ...count, id: id(999) }] }).success).toBe(
      false,
    );
  });
});
