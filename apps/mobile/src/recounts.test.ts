import { describe, expect, it, vi } from 'vitest';
import { findRecount, loadMyRecounts } from './recounts';

const ROW = { itemId: 'i1', barcode: '6290001', name: 'حليب', round: 2 };

describe('my recounts', () => {
  it('requests the my-recounts path of the task (id encoded)', async () => {
    const get = vi.fn().mockResolvedValue([ROW]);
    await loadMyRecounts({ get }, 'a/b');
    expect(get).toHaveBeenCalledWith('/tasks/a%2Fb/my-recounts');
  });

  it('keeps only the known fields, so a balance field never reaches the screen', async () => {
    const get = vi.fn().mockResolvedValue([{ ...ROW, theoretical: '10', counted: '4' }]);
    const rows = await loadMyRecounts({ get }, 't1');
    expect(rows).toEqual([ROW]);
    expect(Object.keys(rows[0] as object).sort()).toEqual(['barcode', 'itemId', 'name', 'round']);
  });

  it('returns an empty list when nothing is requested', async () => {
    expect(await loadMyRecounts({ get: <T>() => Promise.resolve([] as T) }, 't1')).toEqual([]);
  });

  it('propagates a failure so the screen can show it', async () => {
    const get = vi.fn().mockRejectedValue(new Error('NETWORK'));
    await expect(loadMyRecounts({ get }, 't1')).rejects.toThrow('NETWORK');
  });

  it('findRecount matches by exact barcode only', () => {
    expect(findRecount([ROW], '6290001')).toEqual(ROW);
    expect(findRecount([ROW], '629000')).toBeUndefined();
    expect(findRecount([ROW], '62900019')).toBeUndefined();
    expect(findRecount([], '6290001')).toBeUndefined();
  });
});
