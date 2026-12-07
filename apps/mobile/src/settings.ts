// إعدادات الجهاز: صوت المسح واهتزازه وأنواع الباركود التي تقرأها الكاميرا. تُحفظ محلياً؛ أي قيمة تالفة ترجع للافتراضي.
// Device settings: the scan sound, its vibration, and the barcode types the camera reads. Saved locally; any corrupt value falls back to the default.
export type BarcodeType =
  | 'ean13'
  | 'ean8'
  | 'upc_a'
  | 'upc_e'
  | 'code128'
  | 'code39'
  | 'code93'
  | 'itf14'
  | 'codabar'
  | 'qr'
  | 'datamatrix'
  | 'pdf417'
  | 'aztec';

export interface BarcodeTypeInfo {
  id: BarcodeType;
  label: string;
  dim: '1d' | '2d';
}
// باركود خطي (1D) وثنائي الأبعاد (2D). Linear (1D) and two-dimensional (2D).
export const BARCODE_TYPES: readonly BarcodeTypeInfo[] = [
  { id: 'ean13', label: 'EAN-13', dim: '1d' },
  { id: 'ean8', label: 'EAN-8', dim: '1d' },
  { id: 'upc_a', label: 'UPC-A', dim: '1d' },
  { id: 'upc_e', label: 'UPC-E', dim: '1d' },
  { id: 'code128', label: 'Code 128', dim: '1d' },
  { id: 'code39', label: 'Code 39', dim: '1d' },
  { id: 'code93', label: 'Code 93', dim: '1d' },
  { id: 'itf14', label: 'ITF-14', dim: '1d' },
  { id: 'codabar', label: 'Codabar', dim: '1d' },
  { id: 'qr', label: 'QR', dim: '2d' },
  { id: 'datamatrix', label: 'Data Matrix', dim: '2d' },
  { id: 'pdf417', label: 'PDF417', dim: '2d' },
  { id: 'aztec', label: 'Aztec', dim: '2d' },
];
const KNOWN = new Set<string>(BARCODE_TYPES.map((t) => t.id));

export interface Settings {
  sound: boolean;
  vibration: boolean;
  barcodeTypes: BarcodeType[];
}
// الافتراضي = ما كانت الكاميرا تقرؤه قبل الإعدادات. The default = what the camera read before settings existed.
export const DEFAULT_SETTINGS: Settings = {
  sound: true,
  vibration: true,
  barcodeTypes: ['ean13', 'ean8', 'upc_a', 'code128', 'qr'],
};
export const SETTINGS_KEY = 'inventory.settings';

// يحتفظ بالمعروف فقط، دون تكرار وبترتيب القائمة؛ إن لم يبقَ شيء يرجع للافتراضي (الكاميرا لا تعمل بلا نوع).
// Keeps known types only, deduplicated in list order; if none remain it falls back to the default (the camera cannot work with no type).
export const sanitizeTypes = (list: unknown): BarcodeType[] => {
  const given = new Set(Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);
  const kept = BARCODE_TYPES.filter((t) => given.has(t.id)).map((t) => t.id);
  return kept.length > 0 ? kept : [...DEFAULT_SETTINGS.barcodeTypes];
};

export const parseSettings = (raw: string | null): Settings => {
  if (!raw) return { ...DEFAULT_SETTINGS, barcodeTypes: [...DEFAULT_SETTINGS.barcodeTypes] };
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    return {
      sound: typeof v['sound'] === 'boolean' ? v['sound'] : DEFAULT_SETTINGS.sound,
      vibration: typeof v['vibration'] === 'boolean' ? v['vibration'] : DEFAULT_SETTINGS.vibration,
      barcodeTypes: sanitizeTypes(v['barcodeTypes']),
    };
  } catch {
    return { ...DEFAULT_SETTINGS, barcodeTypes: [...DEFAULT_SETTINGS.barcodeTypes] };
  }
};

// تبديل نوع: يرجع null إن كان سيُفرغ القائمة («يجب أن يبقى نوع واحد على الأقل»). Toggle a type: null if it would empty the list.
export const toggleType = (list: readonly BarcodeType[], id: BarcodeType): BarcodeType[] | null => {
  if (!KNOWN.has(id)) return null;
  const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  return next.length === 0 ? null : sanitizeTypes(next);
};

export interface SettingsStorage {
  getItem: (k: string) => Promise<string | null>;
  setItem: (k: string, v: string) => Promise<void>;
}
export const loadSettings = async (storage: SettingsStorage): Promise<Settings> => {
  try {
    return parseSettings(await storage.getItem(SETTINGS_KEY));
  } catch {
    return parseSettings(null);
  }
};
// فشل الحفظ لا يعطّل العمل: يبقى الإعداد في الذاكرة لهذه الجلسة. A failed save never blocks work: the setting stays in memory for this session.
export const saveSettings = async (storage: SettingsStorage, s: Settings): Promise<boolean> => {
  try {
    await storage.setItem(SETTINGS_KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
};
