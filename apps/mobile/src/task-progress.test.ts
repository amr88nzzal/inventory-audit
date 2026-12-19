import { describe, expect, it } from 'vitest';
import { loadProgress, progressById, progressOf } from './task-progress';

describe('progressOf', () => {
  it('computes counted/total and a rounded percent', () => {
    expect(progressOf({ id: 'a', balancesCount: 40, countedItems: 12 })).toEqual({
      counted: 12,
      total: 40,
      percent: 30,
      label: 'عُدَّ 12 من 40 صنف',
    });
  });
  it('caps at 100 and floors negatives at 0', () => {
    expect(progressOf({ id: 'a', balancesCount: 10, countedItems: 15 })?.percent).toBe(100);
    expect(progressOf({ id: 'a', balancesCount: 10, countedItems: -2 })?.counted).toBe(0);
  });
  it('hides progress for blind counts, no balance, or no row', () => {
    expect(progressOf({ id: 'a', balancesCount: 10, countedItems: null })).toBeNull();
    expect(progressOf({ id: 'a', balancesCount: 0, countedItems: 3 })).toBeNull();
    expect(progressOf({ id: 'a', balancesCount: null, countedItems: 3 })).toBeNull();
    expect(progressOf(undefined)).toBeNull();
  });
  it('shows 0 percent for a started task with nothing counted', () => {
    expect(progressOf({ id: 'a', balancesCount: 10, countedItems: 0 })?.percent).toBe(0);
  });
});

describe('progressById / loadProgress', () => {
  it('keys visible rows by task id', () => {
    const m = progressById([
      { id: 'a', balancesCount: 4, countedItems: 1 },
      { id: 'b', balancesCount: 4, countedItems: null },
    ]);
    expect([...m.keys()]).toEqual(['a']);
  });
  it('never throws: a failing summary gives an empty map', async () => {
    const api = { get: () => Promise.reject(new Error('403')) } as never;
    expect((await loadProgress(api)).size).toBe(0);
  });
  it('reads /tasks/summary', async () => {
    let path = '';
    const api = {
      get: (p: string) => {
        path = p;
        return Promise.resolve({ inProgress: [{ id: 'a', balancesCount: 2, countedItems: 1 }] });
      },
    } as never;
    expect((await loadProgress(api)).get('a')?.percent).toBe(50);
    expect(path).toBe('/tasks/summary');
  });
});
