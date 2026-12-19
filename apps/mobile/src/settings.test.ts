import { describe, expect, it } from 'vitest';
import {
  BARCODE_TYPES,
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  countingVisibility,
  loadSettings,
  parseSettings,
  sanitizeTypes,
  saveSettings,
  toggleType,
  withLegacyCamera,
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
    expect(s).toEqual({
      sound: false,
      vibration: true,
      hideDamaged: false,
      hideCamera: false,
      barcodeTypes: ['qr'],
    });
  });
  it('sound and vibration are independent, as are the simplification switches', () => {
    const s = parseSettings(
      JSON.stringify({ sound: false, vibration: true, hideDamaged: true, hideCamera: false }),
    );
    expect(s.sound).toBe(false);
    expect(s.vibration).toBe(true);
    expect(s.hideDamaged).toBe(true);
    expect(s.hideCamera).toBe(false);
    const t = parseSettings(JSON.stringify({ sound: true, vibration: false, hideCamera: true }));
    expect(t.sound).toBe(true);
    expect(t.vibration).toBe(false);
    expect(t.hideDamaged).toBe(false);
    expect(t.hideCamera).toBe(true);
  });
  it('settings saved before the simplification switches load with nothing hidden', () => {
    const s = parseSettings(
      JSON.stringify({ sound: true, vibration: false, barcodeTypes: ['qr'] }),
    );
    expect(s.hideDamaged).toBe(false);
    expect(s.hideCamera).toBe(false);
  });
  it('a non-boolean simplification switch falls back to visible, never to hidden', () => {
    const s = parseSettings(JSON.stringify({ hideDamaged: 'yes', hideCamera: 1 }));
    expect(s.hideDamaged).toBe(false);
    expect(s.hideCamera).toBe(false);
  });
});

describe('countingVisibility', () => {
  it('shows damaged and camera by default', () => {
    expect(countingVisibility(DEFAULT_SETTINGS)).toEqual({ damaged: true, camera: true });
  });
  it('each switch hides only its own part of the counting UI', () => {
    expect(countingVisibility({ ...DEFAULT_SETTINGS, hideDamaged: true })).toEqual({
      damaged: false,
      camera: true,
    });
    expect(countingVisibility({ ...DEFAULT_SETTINGS, hideCamera: true })).toEqual({
      damaged: true,
      camera: false,
    });
    expect(
      countingVisibility({ ...DEFAULT_SETTINGS, hideDamaged: true, hideCamera: true }),
    ).toEqual({ damaged: false, camera: false });
  });
});

describe('withLegacyCamera', () => {
  it('an old camera-off key keeps the camera hidden when settings predate the switch', () => {
    const raw = JSON.stringify({ sound: true, vibration: true, barcodeTypes: ['qr'] });
    expect(withLegacyCamera(parseSettings(raw), raw, 'off').hideCamera).toBe(true);
    expect(withLegacyCamera(parseSettings(null), null, 'off').hideCamera).toBe(true);
  });
  it('an explicit hideCamera in settings wins over the old key, both ways', () => {
    const shown = JSON.stringify({ hideCamera: false });
    expect(withLegacyCamera(parseSettings(shown), shown, 'off').hideCamera).toBe(false);
    const hidden = JSON.stringify({ hideCamera: true });
    expect(withLegacyCamera(parseSettings(hidden), hidden, 'on').hideCamera).toBe(true);
  });
  it('no old key (or camera on) changes nothing', () => {
    expect(withLegacyCamera(DEFAULT_SETTINGS, null, null)).toBe(DEFAULT_SETTINGS);
    expect(withLegacyCamera(DEFAULT_SETTINGS, null, 'on')).toBe(DEFAULT_SETTINGS);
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
    const s = {
      sound: false,
      vibration: false,
      hideDamaged: true,
      hideCamera: true,
      barcodeTypes: ['qr' as const],
    };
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
