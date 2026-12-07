import { describe, expect, it } from 'vitest';
import {
  BARCODE_TYPES,
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  loadSettings,
  parseSettings,
  sanitizeTypes,
  saveSettings,
  toggleType,
} from './settings';

describe('parseSettings', () => {
  it('no value or garbage gives the defaults (a fresh copy each time)', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('not json')).toEqual(DEFAULT_SETTINGS);
    const a = parseSettings(null);
    a.barcodeTypes.push('aztec');
    expect(DEFAULT_SETTINGS.barcodeTypes).not.toContain('aztec');
  });
  it('keeps valid fields and defaults only the invalid ones', () => {
    const s = parseSettings(
      JSON.stringify({ sound: false, vibration: 'yes', barcodeTypes: ['qr'] }),
    );
    expect(s).toEqual({ sound: false, vibration: true, barcodeTypes: ['qr'] });
  });
});

describe('parseSettings types', () => {
  it('a non-boolean sound or vibration falls back to the default, not to the value', () => {
    const s = parseSettings(JSON.stringify({ sound: 'no', vibration: 0 }));
    expect(s.sound).toBe(true);
    expect(s.vibration).toBe(true);
  });
});

describe('sanitizeTypes', () => {
  it('drops unknown ids and duplicates and orders by the list', () => {
    expect(sanitizeTypes(['qr', 'nope', 'ean13', 'qr', 5])).toEqual(['ean13', 'qr']);
  });
  it('an empty or invalid list falls back to the default, never to nothing', () => {
    expect(sanitizeTypes([])).toEqual(DEFAULT_SETTINGS.barcodeTypes);
    expect(sanitizeTypes(['x'])).toEqual(DEFAULT_SETTINGS.barcodeTypes);
    expect(sanitizeTypes('qr')).toEqual(DEFAULT_SETTINGS.barcodeTypes);
  });
});

describe('toggleType', () => {
  it('adds and removes a type', () => {
    expect(toggleType(['ean13'], 'qr')).toEqual(['ean13', 'qr']);
    expect(toggleType(['ean13', 'qr'], 'qr')).toEqual(['ean13']);
  });
  it('refuses to remove the last type (null)', () => {
    expect(toggleType(['ean13'], 'ean13')).toBeNull();
  });
  it('ignores an unknown id', () => {
    expect(toggleType(['ean13'], 'bogus' as never)).toBeNull();
  });
  it('the catalogue has 9 linear and 4 two-dimensional types', () => {
    expect(BARCODE_TYPES.filter((t) => t.dim === '1d')).toHaveLength(9);
    expect(BARCODE_TYPES.filter((t) => t.dim === '2d')).toHaveLength(4);
  });
});

describe('storage', () => {
  it('round-trips through the storage key', async () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: async (k: string) => mem.get(k) ?? null,
      setItem: async (k: string, v: string) => void mem.set(k, v),
    };
    const s = { sound: false, vibration: false, barcodeTypes: ['qr' as const] };
    expect(await saveSettings(storage, s)).toBe(true);
    expect(mem.has(SETTINGS_KEY)).toBe(true);
    expect(await loadSettings(storage)).toEqual(s);
  });
  it('a failing storage never throws', async () => {
    const bad = {
      getItem: async () => {
        throw new Error('x');
      },
      setItem: async () => {
        throw new Error('x');
      },
    };
    expect(await loadSettings(bad)).toEqual(DEFAULT_SETTINGS);
    expect(await saveSettings(bad, DEFAULT_SETTINGS)).toBe(false);
  });
});
