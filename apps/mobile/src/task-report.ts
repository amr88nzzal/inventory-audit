import { ApiError } from './api';
import type { Tone } from './scan-result';

// تقرير المهمة على الموبايل (للمشرف): ملخص الفروقات وأكبر الفروقات، ومشاركة CSV الكامل. الخادم يحجبه عمّن لا يملك `read_all`.
// A mobile task report (supervisors): the variance summary and the biggest differences, plus sharing the full CSV. The server hides it from anyone without `read_all`.
export interface ReportSummary {
  items: number;
  matched: number;
  over: number;
  short: number;
  flagged: number;
  totalCounted: string;
  totalTheoretical: string;
  totalDifference: string;
  unknownBarcodes: number;
  damagedQuantity: string;
  recountPending: number;
}
export interface ReportRowLite {
  itemId: string;
  barcode: string;
  name: string;
  baseUnit: string;
  counted: string;
  theoretical: string;
  difference: string;
  status: 'match' | 'over' | 'short';
  flaggedForRecount: boolean;
}
export interface TaskReport {
  summary: ReportSummary;
  // مجمَّدة بعد الإغلاق. Frozen after close.
  frozen: boolean;
  rows: ReportRowLite[];
}
export interface ReportApi {
  getPage: <T>(path: string) => Promise<{ data: T; meta: Record<string, unknown> }>;
  getText: (path: string) => Promise<string>;
}

export const REPORT_ROWS = 20;

const MESSAGES: Record<string, string> = {
  FORBIDDEN: 'لا تملك صلاحية عرض تقرير المهمة',
  NOT_FOUND: 'المهمة غير موجودة أو ليست ضمن نطاقك',
  NETWORK: 'لا اتصال بالخادم، حاول مرة أخرى',
};
export const reportErrorMessage = (e: unknown): string => {
  if (e instanceof ApiError) return MESSAGES[e.code] ?? `تعذّر تحميل التقرير (${e.code})`;
  return 'تعذّر تحميل التقرير';
};

// أكبر الفروقات أولاً (الترتيب من الخادم)، ولا نعرض المطابق. Biggest differences first (server order); matches are not shown.
export const loadTaskReport = async (api: ReportApi, taskId: string): Promise<TaskReport> => {
  const r = await api.getPage<ReportRowLite[]>(
    `/tasks/${encodeURIComponent(taskId)}/results?page=1&pageSize=100&sort=difference&filter=all`,
  );
  const m = r.meta as { frozen?: boolean; summary?: ReportSummary };
  if (!m.summary) throw new ApiError(502, 'BAD_RESPONSE', 'Missing summary');
  return {
    summary: m.summary,
    frozen: m.frozen === true,
    rows: r.data.filter((x) => x.status !== 'match').slice(0, REPORT_ROWS),
  };
};

export interface SummaryLine {
  label: string;
  value: string;
  tone: Tone;
}
// بطاقات الملخص: أخضر مطابق، برتقالي زيادة/نقص، أحمر معلَّم لإعادة العدّ. Summary cards: green match, orange over/short, red flagged for recount.
export const summaryLines = (s: ReportSummary): SummaryLine[] => {
  const lines: SummaryLine[] = [
    { label: 'أصناف في التقرير', value: String(s.items), tone: 'idle' },
    { label: 'مطابق', value: String(s.matched), tone: 'success' },
    { label: 'زيادة', value: String(s.over), tone: 'warning' },
    { label: 'نقص', value: String(s.short), tone: 'warning' },
    { label: 'معلَّم لإعادة العدّ', value: String(s.flagged), tone: s.flagged > 0 ? 'error' : 'idle' },
    { label: 'الفرق الإجمالي', value: s.totalDifference, tone: 'idle' },
  ];
  if (s.unknownBarcodes > 0)
    lines.push({ label: 'باركودات غير معرّفة', value: String(s.unknownBarcodes), tone: 'error' });
  if (Number(s.damagedQuantity) > 0)
    lines.push({ label: 'كمية تالفة', value: s.damagedQuantity, tone: 'warning' });
  if (s.recountPending > 0)
    lines.push({ label: 'إعادة عدّ معلّقة', value: String(s.recountPending), tone: 'warning' });
  return lines;
};

// سطر الصنف: الاسم ثم المعدود مقابل النظري والفرق بإشارته. A row line: name, then counted vs theoretical and the signed difference.
export const rowLine = (r: ReportRowLite): { title: string; detail: string } => {
  const diff = Number(r.difference);
  const signed = diff > 0 ? `+${r.difference}` : r.difference;
  return {
    title: r.name || r.barcode,
    detail: `${r.barcode} · معدود ${r.counted} / نظري ${r.theoretical} ${r.baseUnit} · الفرق ${signed}${r.flaggedForRecount ? ' · إعادة عدّ' : ''}`,
  };
};

// ملف النتائج الكامل (كل الصفحات) للمشاركة، وعنوانه. The full results file (every page) for sharing, and its title.
export const loadResultsCsv = (api: ReportApi, taskId: string): Promise<string> =>
  api.getText(`/tasks/${encodeURIComponent(taskId)}/results/export`);
export const csvTitle = (taskNo: number): string => `task-${taskNo}-results.csv`;
