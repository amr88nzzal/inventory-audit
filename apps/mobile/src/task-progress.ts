// تقدّم المهام في شاشة اختيار المهمة: يُدمج ملخص الخادم (`/tasks/summary`) مع قائمة المهام. الملخص اختياري؛
// فلا يُعطَّل اختيار المهمة إن فشل أو غابت الصلاحية. التقدم يُخفى حين `countedItems` = null (عدّ أعمى) أو لا رصيد نظري.
// Task progress on the task picker: the server summary (`/tasks/summary`) is merged into the task list. It is optional, so
// picking a task never breaks if it fails or the permission is missing. Progress is hidden when `countedItems` is null (blind count) or there is no theoretical balance.
export interface SummaryRow {
  id: string;
  // null في مهمة عمياء لغير المشرف: حجم اللقطة مخفي. null on a blind task for non-supervisors: the snapshot size is hidden.
  balancesCount: number | null;
  countedItems: number | null;
}
export interface Progress {
  counted: number;
  total: number;
  percent: number;
  label: string;
}

export const progressOf = (row: SummaryRow | undefined): Progress | null => {
  if (!row || row.countedItems === null || row.balancesCount === null || row.balancesCount <= 0)
    return null;
  const counted = Math.max(0, row.countedItems);
  const total = row.balancesCount;
  return {
    counted,
    total,
    percent: Math.min(100, Math.round((counted / total) * 100)),
    label: `عُدَّ ${counted} من ${total} صنف`,
  };
};

export const progressById = (rows: readonly SummaryRow[]): Map<string, Progress> => {
  const m = new Map<string, Progress>();
  for (const r of rows) {
    const p = progressOf(r);
    if (p) m.set(r.id, p);
  }
  return m;
};

// يجلب الملخص دون أن يرمي. Fetches the summary and never throws.
export const loadProgress = async (api: {
  get: <T>(path: string) => Promise<T>;
}): Promise<Map<string, Progress>> => {
  try {
    const s = await api.get<{ inProgress: SummaryRow[] }>('/tasks/summary');
    return progressById(s.inProgress);
  } catch {
    return new Map();
  }
};
