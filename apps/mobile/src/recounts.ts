// أصناف إعادة العدّ المطلوبة من المراجع الثاني: اسم وباركود وجولة فقط، بلا أي رصيد أو عدّ سابق.
// Recount items requested from the second reviewer: name, barcode and round only, never a balance or an earlier count.
export interface MyRecount {
  itemId: string;
  barcode: string;
  name: string;
  round: number;
}
export interface RecountTransport {
  get: <T>(path: string) => Promise<T>;
}

// يجلب ما على المستخدم إعادة عدّه في المهمة. Fetch what the user must recount in the task.
export const loadMyRecounts = async (
  api: RecountTransport,
  taskId: string,
): Promise<MyRecount[]> => {
  const rows = await api.get<MyRecount[]>(`/tasks/${encodeURIComponent(taskId)}/my-recounts`);
  // نحتفظ بالحقول المعروفة فقط، فلا يتسرب شيء إضافي إلى الشاشة. Keep only the known fields so nothing extra reaches the screen.
  return rows.map((r) => ({
    itemId: r.itemId,
    barcode: r.barcode,
    name: r.name,
    round: r.round,
  }));
};

// هل الباركود المسموح الآن ضمن المطلوب؟ Is the scanned barcode one of the requested recounts?
export const findRecount = (list: readonly MyRecount[], barcode: string): MyRecount | undefined =>
  list.find((r) => r.barcode === barcode);
