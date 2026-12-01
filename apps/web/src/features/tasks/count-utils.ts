// أدوات نقية لمحطة العدّ. Pure helpers for the count station.

// «12.000000» ← «12»: عرض الكميات بلا أصفار زائدة (حتى 3 منازل). Quantities without trailing zeros (up to 3 decimals).
export const formatQty = (value: string | number): string => {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return String(Math.round(n * 1000) / 1000);
};

// زر + و−: خطوة بعدد صحيح لا ينزل عن 1 ويحافظ على الكسور (3 منازل). The +/− stepper: whole steps, never below 1, keeps fractions (3 decimals).
export const stepQty = (current: string, delta: 1 | -1): string => {
  const n = Number(current.trim());
  const base = current.trim() !== '' && Number.isFinite(n) && n > 0 ? n : 1;
  return String(Math.max(1, Math.round((base + delta) * 1000) / 1000));
};

// الكمية بوحدة الأساس = الكمية × عامل الوحدة (1 للأساس). Base quantity = quantity × unit factor (1 for the base unit).
export const toBase = (quantity: string, factor: string | null): number =>
  Math.round(Number(quantity) * Number(factor ?? 1) * 1000) / 1000;

export interface SessionEntry {
  id: string;
  // مفتاح الصنف (معرّفه أو باركود المجهول) لحساب الأصناف المميّزة. Item key (its id, or the barcode of an unknown item) for distinct items.
  key: string;
}
export interface SessionStats {
  entries: number;
  items: number;
  minutes: number;
  // إدخالات في الساعة؛ null قبل مرور دقيقة (رقم غير موثوق). Entries per hour; null before a minute has passed (not reliable).
  perHour: number | null;
}

// عدّادات جلسة العدّ الحالية للمدقق نفسه. The counter's own stats for the current session.
export const sessionStats = (log: SessionEntry[], startedAt: number, now: number): SessionStats => {
  const minutes = Math.max(0, Math.floor((now - startedAt) / 60000));
  return {
    entries: log.length,
    items: new Set(log.map((e) => e.key)).size,
    minutes,
    perHour: minutes >= 1 ? Math.round((log.length * 60) / minutes) : null,
  };
};
