import type { QueuedOp } from '@inventory/shared';
import { describe, expect, it } from 'vitest';
import { describeQueue } from './queue-view';

const q = (
  id: string,
  over: Partial<QueuedOp> = {},
  payload: unknown = { barcode: id, quantity: '2' },
): QueuedOp => ({
  id,
  kind: 'scan',
  payload,
  createdAt: 1,
  attempts: 0,
  nextAttemptAt: 0,
  status: 'pending',
  ...over,
});

describe('describeQueue', () => {
  it('puts failed first, then newest', () => {
    const rows = describeQueue([
      q('old', { createdAt: 1 }),
      q('new', { createdAt: 5 }),
      q('bad', { createdAt: 2, status: 'failed' }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(['bad', 'new', 'old']);
  });

  it('shows barcode, quantity and an Arabic reason; unknown codes pass through', () => {
    const [a, b, c] = describeQueue([
      q('a', { status: 'failed', lastError: 'RECOUNT_RESTRICTED', createdAt: 3 }),
      q('b', { status: 'failed', lastError: 'WEIRD_CODE', createdAt: 2 }),
      q('c', { createdAt: 1 }),
    ]);
    expect(a).toMatchObject({
      barcode: 'a',
      quantity: '2',
      state: 'failed',
      reason: 'الصنف في إعادة عدّ لمراجع آخر',
    });
    expect(b!.reason).toBe('WEIRD_CODE');
    expect(c!.reason).toBeNull();
  });

  it('tolerates a malformed payload', () => {
    expect(
      describeQueue([q('x', {}, null as never), q('y', {}, { barcode: 5 })]).map((r) => r.barcode),
    ).toEqual(['—', '—']);
  });
});
