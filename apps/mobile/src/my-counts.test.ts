import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import {
  buildVoidEvent,
  describeMyCounts,
  loadMyCounts,
  voidErrorMessage,
  voidMyCount,
} from './my-counts';

const scan = (o: Record<string, unknown>) => ({
  id: 'c1',
  kind: 'count',
  userId: 'u1',
  barcode: '6290001',
  itemName: 'حليب',
  quantity: '3',
  unitName: 'علبة',
  voided: false,
  scannedAt: '2026-11-30T10:00:00.000Z',
  note: 'x',
  ...o,
});
const getOf = (rows: unknown[]) =>
  vi.fn(async (path: string) => (path === '/auth/me' ? { id: 'u1' } : rows));

describe('loadMyCounts', () => {
  it('requests the count kind of the task (id encoded) and the current user', async () => {
    const get = getOf([]);
    await loadMyCounts({ get: get as never }, 'a/b');
    expect(get).toHaveBeenCalledWith('/auth/me');
    expect(get).toHaveBeenCalledWith('/tasks/a%2Fb/scans?kind=count&page=1&pageSize=50');
  });

  it('keeps only my own counts, so a supervisor never sees others as mine', async () => {
    const get = getOf([
      scan({}),
      scan({ id: 'c2', userId: 'u2' }),
      scan({ id: 'v', kind: 'void' }),
    ]);
    const rows = await loadMyCounts({ get: get as never }, 't1');
    expect(rows.map((r) => r.id)).toEqual(['c1']);
  });

  it('maps known fields only and defaults a missing barcode/quantity', async () => {
    const get = getOf([scan({ barcode: null, quantity: null })]);
    const [r] = await loadMyCounts({ get: get as never }, 't1');
    expect(r).toEqual({
      id: 'c1',
      barcode: '',
      itemName: 'حليب',
      quantity: '0',
      unitName: 'علبة',
      voided: false,
      scannedAt: '2026-11-30T10:00:00.000Z',
    });
  });

  it('propagates a failure', async () => {
    const get = vi.fn().mockRejectedValue(new Error('NETWORK'));
    await expect(loadMyCounts({ get }, 't1')).rejects.toThrow('NETWORK');
  });
});

describe('describeMyCounts', () => {
  it('allows void only for a count that is not voided', () => {
    const base = {
      id: 'a',
      barcode: 'b',
      itemName: null,
      quantity: '1',
      unitName: null,
      scannedAt: '',
    };
    const rows = describeMyCounts([
      { ...base, voided: false },
      { ...base, id: 'b', voided: true },
    ]);
    expect(rows.map((r) => r.canVoid)).toEqual([true, false]);
  });
});

describe('buildVoidEvent', () => {
  it('builds a void event with a fresh id and the current time', () => {
    const e = buildVoidEvent(
      'c1',
      () => 'new-id',
      () => new Date('2026-11-30T12:00:00Z'),
    );
    expect(e).toEqual({
      id: 'new-id',
      kind: 'void',
      voidsId: 'c1',
      scannedAt: '2026-11-30T12:00:00.000Z',
    });
  });
});

describe('voidMyCount', () => {
  const ev = { id: 'e1', kind: 'void' as const, voidsId: 'c1', scannedAt: 'T' };
  it('posts one event to the task scans path and returns null on success', async () => {
    const post = vi.fn().mockResolvedValue([{ id: 'e1', status: 'created' }]);
    expect(await voidMyCount({ post }, 'a/b', ev)).toBeNull();
    expect(post).toHaveBeenCalledWith('/tasks/a%2Fb/scans', { events: [ev] });
  });

  it('treats a duplicate as success (already sent)', async () => {
    const post = vi.fn().mockResolvedValue([{ id: 'e1', status: 'duplicate' }]);
    expect(await voidMyCount({ post }, 't', ev)).toBeNull();
  });

  it('maps a rejected code to an Arabic message', async () => {
    const post = vi
      .fn()
      .mockResolvedValue([{ id: 'e1', status: 'rejected', code: 'ALREADY_VOIDED' }]);
    expect(await voidMyCount({ post }, 't', ev)).toBe('العدّة مُبطَلة سابقاً');
  });

  it('maps an HTTP error code and a missing result', async () => {
    const down = vi.fn().mockRejectedValue(new ApiError(409, 'TASK_NOT_RUNNING', 'x'));
    expect(await voidMyCount({ post: down }, 't', ev)).toBe('المهمة ليست قيد التنفيذ');
    const empty = vi.fn().mockResolvedValue([]);
    expect(await voidMyCount({ post: empty }, 't', ev)).toBe('تعذّر الإبطال');
    const odd = vi.fn().mockRejectedValue(new Error('boom'));
    expect(await voidMyCount({ post: odd }, 't', ev)).toBe('تعذّر الإبطال');
  });
});

describe('voidErrorMessage', () => {
  it('falls back for unknown codes', () => {
    expect(voidErrorMessage('WHATEVER')).toBe('تعذّر الإبطال');
    expect(voidErrorMessage(undefined)).toBe('تعذّر الإبطال');
  });
});
