import type { LookupFeedback } from './scan';
import { parseQuantity } from './scan-events';

// نتيجة المسح الظاهرة بلون كبير: أخضر نجاح، أحمر غير معرّف، برتقالي تحذير/دون اتصال، رمادي انتظار. دالة نقية فتُختبر.
// The scan outcome shown as a big colour: green success, red unknown, orange warning/offline, grey idle. A pure function, so it is tested.
export type Tone = 'idle' | 'success' | 'error' | 'warning';
export interface ScanOutcome {
  tone: Tone;
  title: string;
  detail: string;
}

export const IDLE_OUTCOME: ScanOutcome = {
  tone: 'idle',
  title: 'جاهز للمسح',
  detail: 'وجّه الكاميرا نحو الباركود',
};

export const outcomeFor = (
  fb: LookupFeedback,
  barcode: string,
  recountRound?: number,
): ScanOutcome => {
  if (fb.kind === 'found') {
    const parts = [`سُجّل · ${barcode}`];
    if (recountRound !== undefined) parts.push(`إعادة عدّ، الجولة ${recountRound}`);
    if (fb.mine) parts.push(`عددتَ منه سابقاً: ${fb.mine.quantity} ${fb.mine.unit}`);
    return { tone: 'success', title: fb.name, detail: parts.join(' · ') };
  }
  if (fb.kind === 'restricted')
    return {
      tone: 'warning',
      title: 'الصنف قيد إعادة عدّ لمراجع آخر',
      detail: `قد يُرفض عند المزامنة · ${barcode}`,
    };
  if (fb.kind === 'outOfScope')
    return {
      tone: 'error',
      title: 'خارج نطاق المهمة',
      detail: `${fb.name} · لم يُسجَّل · ${barcode}`,
    };
  if (fb.kind === 'unknown') return { tone: 'error', title: 'باركود غير معرّف', detail: barcode };
  return { tone: 'warning', title: 'حُفظ دون اتصال', detail: barcode };
};

// زر + و−: خطوة بعدد صحيح، لا ينزل عن 1، ويحافظ على الكسور (حتى 6 منازل مثل مخطط الخادم)
// ويقبل التعبيرات والأرقام العربية/الفارسية عبر parseQuantity (6*24 ثم + تصير 145).
// The + / − stepper: whole steps, never below 1, keeps fractions (up to 6 decimals like the
// server schema) and accepts expressions and Arabic/Persian digits via parseQuantity
// (6*24 then + becomes 145).
export const stepQty = (current: string, delta: 1 | -1): string => {
  const parsed = parseQuantity(current);
  const base = parsed === null ? 1 : Number(parsed);
  const next = Math.max(1, Math.round((base + delta) * 1e6) / 1e6);
  return String(next);
};
