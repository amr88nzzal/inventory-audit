// رد `GET /tasks/:id/lookup/:barcode`: لا يحتاج صلاحية قراءة الأصناف. The reply of the task lookup: needs no item-read permission.
export interface TaskLookup {
  found: boolean;
  item: { name: string; baseUnit: string } | null;
  mine: { entries: number; baseQuantity: string };
  restricted: boolean;
}

export type LookupFeedback =
  | { kind: 'found'; name: string; mine?: { quantity: string; unit: string } }
  | { kind: 'unknown' }
  // صنف تحت إعادة عدّ لمراجع آخر: سيرفضه الخادم عند المزامنة. Under someone else's recount: the server will refuse it on sync.
  | { kind: 'restricted' }
  // لا اتصال أو خطأ مؤقت: يُحفظ المسح في الطابور دون حكم عليه. Offline or a transient error: queued, no verdict.
  | { kind: 'offline' };

// نتيجة البحث الفوري عن الباركود لتغذية المستخدم (اهتزاز ورسالة)؛ لا تمنع الحفظ في الطابور في أي حال.
// The instant lookup result that gives the user feedback (haptic + message); it never blocks queueing.
export const lookupFeedback = async (
  lookup: () => Promise<TaskLookup>,
): Promise<LookupFeedback> => {
  try {
    const r = await lookup();
    if (r.restricted) return { kind: 'restricted' };
    if (!r.found || !r.item) return { kind: 'unknown' };
    const mine =
      r.mine.entries > 0 ? { mine: { quantity: r.mine.baseQuantity, unit: r.item.baseUnit } } : {};
    return { kind: 'found', name: r.item.name, ...mine };
  } catch {
    // أي خطأ (ومنه 404 لمهمة غير مسندة) ليس حكماً على الباركود. Any error (a 404 for an unassigned task included) is no verdict on the barcode.
    return { kind: 'offline' };
  }
};
