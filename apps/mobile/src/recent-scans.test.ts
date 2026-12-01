import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import {
  editQueuedQuantity,
  pushRecent,
  RECENT_MAX,
  replaceRecent,
  replaceSentCount,
  setRecentName,
  validEdit,
} from './recent-scans';
import type { RecentScan } from './recent-scans';
import { addToQueue, loadQueue } from './sync';
import type { QueueStorage } from './sync';

const r = (id: string, over: Partial<RecentScan> = {}): RecentScan => ({
  id,
  barcode: `b${id}`,
  name: null,
  quantity: '1',
  ...over,
});
const memory = (): QueueStorage => {
  const raw = new Map<string, string>();
  return {
    getItem: async (k) => raw.get(k) ?? null,
    setItem: async (k, v) => void raw.set(k, v),
  };
};

describe('recent list', () => {
  it('puts the newest first and caps the length', () => {
    let list: RecentScan[] = [];
    for (let i = 1; i <= RECENT_MAX + 3; i += 1) list = pushRecent(list, r(String(i)));
    expect(list).toHaveLength(RECENT_MAX);
    expect(list[0]?.id).toBe(String(RECENT_MAX + 3));
    expect(list.at(-1)?.id).toBe('4');
  });
  it('never lists the same id twice', () => {
    const list = pushRecent(pushRecent([], r('a')), r('a', { quantity: '5' }));
    expect(list).toEqual([r('a', { quantity: '5' })]);
  });
  it('fills a name and replaces fields by id, touching nothing else', () => {
    const list = [r('a'), r('b')];
    expect(setRecentName(list, 'b', 'حليب')[1]?.name).toBe('حليب');
    expect(setRecentName(list, 'b', 'حليب')[0]).toEqual(r('a'));
    expect(replaceRecent(list, 'a', { id: 'z', quantity: '9' })).toEqual([
      r('a', { id: 'z', quantity: '9' }),
      r('b'),
    ]);
  });
});

describe('validEdit', () => {
  it('returns the normalised quantity only when valid and different', () => {
    expect(validEdit('٥', '1')).toBe('5');
    expect(validEdit('1.0', '1')).toBeNull();
    expect(validEdit('0', '1')).toBeNull();
    expect(validEdit('abc', '1')).toBeNull();
    expect(validEdit('2,5', '1')).toBe('2.5');
  });
});

describe('editQueuedQuantity', () => {
  it('changes only the quantity of the queued op and keeps the rest', async () => {
    const s = memory();
    await addToQueue(
      s,
      { id: 'a', kind: 'scan', payload: { barcode: 'x', quantity: '1', taskId: 't' } },
      1,
    );
    await addToQueue(
      s,
      { id: 'b', kind: 'scan', payload: { barcode: 'y', quantity: '1', taskId: 't' } },
      2,
    );
    expect(await editQueuedQuantity(s, 'a', '7')).toBe(true);
    const q = await loadQueue(s);
    expect(q[0]?.payload).toEqual({ barcode: 'x', quantity: '7', taskId: 't' });
    expect(q[1]?.payload).toEqual({ barcode: 'y', quantity: '1', taskId: 't' });
  });
  it('returns false when the op is no longer queued', async () => {
    expect(await editQueuedQuantity(memory(), 'gone', '2')).toBe(false);
  });
});

describe('replaceSentCount', () => {
  const input = {
    taskId: 'a/b',
    oldId: 'old',
    barcode: '629',
    quantity: '4',
    newId: 'new',
    voidId: 'v',
    now: new Date('2026-12-01T10:00:00Z'),
  };
  it('posts void + new count in one batch and returns null on success', async () => {
    const post = vi.fn().mockResolvedValue([
      { id: 'v', status: 'created' },
      { id: 'new', status: 'created' },
    ]);
    expect(await replaceSentCount({ post }, input)).toBeNull();
    expect(post).toHaveBeenCalledWith('/tasks/a%2Fb/scans', {
      events: [
        { id: 'v', kind: 'void', voidsId: 'old', scannedAt: '2026-12-01T10:00:00.000Z' },
        {
          id: 'new',
          kind: 'count',
          barcode: '629',
          quantity: '4',
          scannedAt: '2026-12-01T10:00:00.000Z',
        },
      ],
    });
  });
  it('keeps the location of the replaced count, and omits it when there is none', async () => {
    const post = vi.fn().mockResolvedValue([
      { id: 'v', status: 'created' },
      { id: 'new', status: 'created' },
    ]);
    await replaceSentCount({ post }, { ...input, locationId: 'loc1' });
    const withLoc = (post.mock.calls[0]![1] as { events: Record<string, unknown>[] }).events[1]!;
    expect(withLoc['locationId']).toBe('loc1');
    await replaceSentCount({ post }, input);
    const without = (post.mock.calls[1]![1] as { events: Record<string, unknown>[] }).events[1]!;
    expect(without).not.toHaveProperty('locationId');
  });
  it('a duplicate is success; a rejection of either event is an error message', async () => {
    const dup = vi.fn().mockResolvedValue([
      { id: 'v', status: 'duplicate' },
      { id: 'new', status: 'duplicate' },
    ]);
    expect(await replaceSentCount({ post: dup }, input)).toBeNull();
    const voidRejected = vi.fn().mockResolvedValue([
      { id: 'v', status: 'rejected', code: 'ALREADY_VOIDED' },
      { id: 'new', status: 'created' },
    ]);
    expect(await replaceSentCount({ post: voidRejected }, input)).toBe('العدّة مُبطَلة سابقاً');
    const countRejected = vi.fn().mockResolvedValue([
      { id: 'v', status: 'created' },
      { id: 'new', status: 'rejected', code: 'TASK_NOT_RUNNING' },
    ]);
    expect(await replaceSentCount({ post: countRejected }, input)).toBe('المهمة ليست قيد التنفيذ');
  });
  it('maps http/network errors and missing results', async () => {
    const down = vi.fn().mockRejectedValue(new ApiError(null, 'NETWORK', 'x'));
    expect(await replaceSentCount({ post: down }, input)).toBe('لا اتصال بالخادم، حاول مرة أخرى');
    const missing = vi.fn().mockResolvedValue([{ id: 'v', status: 'created' }]);
    expect(await replaceSentCount({ post: missing }, input)).toBe('تعذّر الإبطال');
  });
});
