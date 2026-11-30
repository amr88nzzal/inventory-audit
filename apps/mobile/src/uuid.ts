// معرّف الحدث (مفتاح عدم التكرار): نفضّل المصدر الأصلي، ونرجع لغيره إن غاب الوحدة الأصلية (Expo Go قد يفتقد ExpoCrypto) كي لا ينهار التطبيق عند الإقلاع.
// The event id (the idempotency key): prefer the native source and fall back when the native module is missing (Expo Go may lack
// ExpoCrypto), so the app never crashes at startup.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// UUID v4 من مصدر عشوائي. A v4 UUID from a random source.
export const randomV4 = (random: () => number = Math.random): string =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

export const makeUuid = (sources: {
  native?: () => string;
  web?: () => string;
  random?: () => number;
}): (() => string) => {
  const order = [sources.native, sources.web].filter((f): f is () => string => f !== undefined);
  // مصدر فشل مرة لا نعيد تجربته. A source that failed once is not retried.
  const dead = new Set<() => string>();
  return () => {
    for (const src of order) {
      if (dead.has(src)) continue;
      try {
        const id = src();
        if (UUID_RE.test(id)) return id;
      } catch {
        /* الوحدة غير متاحة. The module is unavailable. */
      }
      dead.add(src);
    }
    return randomV4(sources.random);
  };
};
