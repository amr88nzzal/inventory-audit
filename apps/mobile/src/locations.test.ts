import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { loadLocations, loadSavedLocation, locationLabel, saveLocation } from './locations';
import type { Loc } from './locations';
import type { QueueStorage } from './sync';

const memory = (): QueueStorage => {
  const raw = new Map<string, string>();
  return {
    getItem: async (k) => raw.get(k) ?? null,
    setItem: async (k, v) => void raw.set(k, v),
  };
};
const L = (id: string): Loc => ({ id, code: `A-${id}`, name: `رف ${id}` });

describe('loadLocations', () => {
  it('requests the warehouse locations (id encoded) and keeps only active ones with known fields', async () => {
    const get = vi.fn().mockResolvedValue([
      { id: '1', code: 'A1', name: 'رف 1', active: true, version: 3, warehouseId: 'w' },
      { id: '2', code: 'A2', name: 'رف 2', active: false },
    ]);
    expect(await loadLocations({ get }, 'a/b')).toEqual([{ id: '1', code: 'A1', name: 'رف 1' }]);
    expect(get).toHaveBeenCalledWith('/warehouses/a%2Fb/locations');
  });
  it('a 403 or a network failure gives an empty list, never a throw', async () => {
    const forbidden = vi.fn().mockRejectedValue(new ApiError(403, 'FORBIDDEN', 'x'));
    expect(await loadLocations({ get: forbidden }, 'w')).toEqual([]);
    const down = vi.fn().mockRejectedValue(new Error('boom'));
    expect(await loadLocations({ get: down }, 'w')).toEqual([]);
  });
});

describe('saved location', () => {
  it('round-trips per task and does not leak between tasks', async () => {
    const s = memory();
    await saveLocation(s, 't1', '1');
    expect(await loadSavedLocation(s, 't1', [L('1')])).toBe('1');
    expect(await loadSavedLocation(s, 't2', [L('1')])).toBeNull();
  });
  it('forgets a location that is no longer available', async () => {
    const s = memory();
    await saveLocation(s, 't1', '9');
    expect(await loadSavedLocation(s, 't1', [L('1')])).toBeNull();
  });
  it('null clears the choice (no location)', async () => {
    const s = memory();
    await saveLocation(s, 't1', '1');
    await saveLocation(s, 't1', null);
    expect(await loadSavedLocation(s, 't1', [L('1')])).toBeNull();
  });
});

describe('locationLabel', () => {
  it('shows code and name', () => {
    expect(locationLabel(L('1'))).toBe('A-1 · رف 1');
  });
});
