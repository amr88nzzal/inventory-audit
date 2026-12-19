// رد `GET /tasks/:id/lookup/:barcode`: لا يحتاج صلاحية قراءة الأصناف. The reply of the task lookup: needs no item-read permission.
export interface TaskLookup {
  found: boolean;
  item: { name: string; baseUnit: string } | null;
  mine: { entries: number; baseQuantity: string };
  restricted: boolean;
  // الصنف خارج نطاق المهمة؛ الخوادم الأقدم لا ترسله. The item is outside the task scope; older servers do not send it.
  outOfScope?: boolean;
  // وحدة التعبئة المطابقة لباركود المسح؛ الخوادم الأقدم لا ترسلها. The pack unit matching the scanned barcode; older servers do not send it.
  matchedUnit?: { name: string; factor: string } | null;
}

export type LookupFeedback =
  | { kind: 'found'; name: string; mine?: { quantity: string; unit: string } }
  | { kind: 'unknown' }
  // صنف تحت إعادة عدّ لمراجع آخر: سيرفضه الخادم عند المزامنة. Under someone else's recount: the server will refuse it on sync.
  | { kind: 'restricted' }
  // صنف خارج فئة/مورّد المهمة: سيرفضه الخادم دائماً. An item outside the task's category/supplier: the server will always refuse it.
  | { kind: 'outOfScope'; name: string }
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
    if (r.outOfScope === true) return { kind: 'outOfScope', name: r.item.name };
    const mine =
      r.mine.entries > 0 ? { mine: { quantity: r.mine.baseQuantity, unit: r.item.baseUnit } } : {};
    // اسم الوحدة ومعاملها في التغذية كي لا يُحتسب الصندوق قطعة صامتاً.
    // The unit name and factor in the feedback so a box is never silently counted as one piece.
    const name = r.matchedUnit
      ? `${r.item.name} · ${r.matchedUnit.name} ×${r.matchedUnit.factor}`
      : r.item.name;
    return { kind: 'found', name, ...mine };
  } catch {
    // أي خطأ (ومنه 404 لمهمة غير مسندة) ليس حكماً على الباركود. Any error (a 404 for an unassigned task included) is no verdict on the barcode.
    return { kind: 'offline' };
  }
};
