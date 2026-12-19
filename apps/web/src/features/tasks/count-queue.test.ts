import { beforeEach, describe, expect, it } from 'vitest';
import {
  discardFailed,
  enqueueCount,
  failureStatus,
  isRetryableFailure,
  loadCountQueue,
  markFailed,
  nextDue,
  payloadOf,
  queueStats,
  retryFailed,
  saveCountQueue,
  wakePending,
} from './count-queue';
import type { CountQueuePayload } from './count-queue';

const payload = (id: string, barcode = '555'): CountQueuePayload => ({
  event: {
    id,
    kind: 'count',
    barcode,
    quantity: '2',
    scannedAt: '2026-12-19T10:00:00.000Z',
  },
  meta: {
    barcode,
    quantity: '2',
    unitId: null,
    unitName: null,
    unitFactor: null,
    locationId: null,
    locationCode: null,
    damaged: false,
    name: null,
    itemId: null,
    baseUnit: null,
    mineEntries: 0,
    mineBaseQuantity: '0',
    mode: 'quick',
  },
});
const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

beforeEach(() => localStorage.clear());

describe('web count durable queue', () => {
  it('persists pending readings per task and reloads them intact', () => {
    let q = enqueueCount([], payload(ID1), 1000);
    q = enqueueCount(q, payload(ID2, '556'), 2000);
    expect(saveCountQueue('t1', q)).toBe(true);
    const loaded = loadCountQueue('t1');
    expect(loaded).toHaveLength(2);
    expect(payloadOf(loaded[0]!).event.id).toBe(ID1);
    expect(loadCountQueue('other-task')).toEqual([]);
    // طابور فارغ يمسح المفتاح. An empty queue removes the key.
    saveCountQueue('t1', []);
    expect(localStorage.getItem('inventory.count.queue.v1.t1')).toBeNull();
  });

  it('a corrupt stored value or invalid event drops alone, never crashing', () => {
    localStorage.setItem('inventory.count.queue.v1.t1', '{broken');
    expect(loadCountQueue('t1')).toEqual([]);
    const good = enqueueCount([], payload(ID1), 1000);
    localStorage.setItem(
      'inventory.count.queue.v1.t1',
      JSON.stringify([...good, { id: 'x', payload: { event: { nope: 1 }, meta: {} } }]),
    );
    expect(loadCountQueue('t1')).toHaveLength(1);
  });

  it('the same event id is never queued twice', () => {
    const q = enqueueCount(enqueueCount([], payload(ID1), 1000), payload(ID1), 2000);
    expect(q).toHaveLength(1);
  });

  it('network and 5xx failures back off and stay pending; wake makes them due', () => {
    let q = enqueueCount([], payload(ID1), 1000);
    q = markFailed(q, ID1, { status: failureStatus(0), message: 'NETWORK' }, 1000);
    expect(queueStats(q)).toEqual({ pending: 1, failed: 0 });
    expect(nextDue(q, 1000)).toBeUndefined();
    expect(nextDue(wakePending(q, 1500), 1500)?.id).toBe(ID1);
    expect(isRetryableFailure(0)).toBe(true);
    expect(isRetryableFailure(503)).toBe(true);
    expect(isRetryableFailure(401)).toBe(true);
  });

  it('permanent failures park as failed at once and are not due again', () => {
    let q = enqueueCount([], payload(ID1), 1000);
    q = markFailed(q, ID1, { status: failureStatus(409), message: 'TASK_NOT_RUNNING' }, 1000);
    expect(queueStats(q)).toEqual({ pending: 0, failed: 1 });
    expect(nextDue(q, Number.MAX_SAFE_INTEGER)).toBeUndefined();
    expect(isRetryableFailure(409)).toBe(false);
    expect(isRetryableFailure(403)).toBe(false);
    // إعادة يدوية ثم تجاهل بعد فشل جديد. Manual retry, then discard after failing again.
    q = retryFailed(q, 2000);
    expect(nextDue(q, 2000)?.id).toBe(ID1);
    q = markFailed(q, ID1, { status: 422, message: 'ITEM_OUT_OF_SCOPE' }, 2000);
    expect(discardFailed(q, ID1)).toEqual([]);
  });
});
