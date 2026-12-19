import { ApiError } from './api';
import { reportErrorMessage } from './task-report';

// مشاركة تقرير المهمة ملفاً حقيقياً عبر تطبيقات الجهاز (واتساب/بريد/ملفات): يُنزَّل من الخادم، يُكتب في ذاكرة التطبيق المؤقتة، ثم تُفتح ورقة المشاركة الأصلية.
// Sharing the task report as a real file through the device apps (WhatsApp/mail/files): downloaded from the server, written to the app cache, then the native share sheet opens.
// CSV متاح الآن، وPDF حين يتيحه الخادم على /tasks/:id/reports/pdf. CSV is available now; PDF once the server serves /tasks/:id/reports/pdf.
export type ReportFileKind = 'csv' | 'pdf';

export interface ReportFile {
  name: string;
  mimeType: string;
  // نوع iOS الموحّد (UTI) ليتعرّف النظام على الملف. The iOS uniform type so the system recognises the file.
  uti: string;
  dialogTitle: string;
}
export const reportFile = (taskNo: number, kind: ReportFileKind): ReportFile =>
  kind === 'csv'
    ? {
        name: `task-${taskNo}-results.csv`,
        mimeType: 'text/csv',
        uti: 'public.comma-separated-values-text',
        dialogTitle: `نتائج المهمة #${taskNo} (CSV)`,
      }
    : {
        name: `task-${taskNo}-report.pdf`,
        mimeType: 'application/pdf',
        uti: 'com.adobe.pdf',
        dialogTitle: `تقرير المهمة #${taskNo} (PDF)`,
      };

export const reportPath = (taskId: string, kind: ReportFileKind): string =>
  kind === 'csv'
    ? `/tasks/${encodeURIComponent(taskId)}/results/export`
    : `/tasks/${encodeURIComponent(taskId)}/reports/pdf`;

export interface ReportDownloadApi {
  getText: (path: string) => Promise<string>;
  getBytes: (path: string, accept?: string) => Promise<Uint8Array>;
}
// CSV نص وPDF بايتات كما هي، بلا تحويل يفسد الملف. CSV as text, PDF as the exact bytes, with no lossy conversion.
export const downloadReport = (
  api: ReportDownloadApi,
  taskId: string,
  kind: ReportFileKind,
): Promise<string | Uint8Array> =>
  kind === 'csv'
    ? api.getText(reportPath(taskId, kind))
    : api.getBytes(reportPath(taskId, kind), 'application/pdf');

export interface ReportShareDeps {
  download: (kind: ReportFileKind) => Promise<string | Uint8Array>;
  // يكتب المحتوى ملفاً في الذاكرة المؤقتة ويعيد مساره (file://). Writes the content to a cache file and returns its file:// uri.
  writeFile: (name: string, content: string | Uint8Array) => Promise<string>;
  // هل ورقة المشاركة الأصلية متاحة على هذا الجهاز/البناء؟ Is the native share sheet available on this device/build?
  isAvailable: () => Promise<boolean>;
  shareFile: (uri: string, file: ReportFile) => Promise<void>;
  // بديل النص المدمج (Share) — للـCSV فقط، فالنص لا يحمل PDF. The built-in text share fallback — CSV only, text cannot carry a PDF.
  shareText: (title: string, message: string) => Promise<void>;
}
export type ShareOutcome = 'file' | 'text';

// المشاركة الأصلية غير متاحة (بناء قديم بلا الوحدة) وPDF لا بديل نصياً له. Native sharing unavailable (an old build without the module) and PDF has no text fallback.
export class ShareUnavailableError extends Error {
  constructor() {
    super('SHARE_UNAVAILABLE');
  }
}

const isEmpty = (content: string | Uint8Array): boolean =>
  typeof content === 'string' ? content.trim().length === 0 : content.length === 0;

// ملف حقيقي متى أمكن؛ إن غابت المشاركة الأصلية فالـCSV يُشارك نصاً كما كان، وPDF يفشل برسالة واضحة بدل ملف فارغ أو نص مشوّه.
// A real file whenever possible; without native sharing the CSV falls back to text as before, and PDF fails clearly instead of an empty or mangled file.
export const shareReport = async (
  deps: ReportShareDeps,
  task: { taskNo: number },
  kind: ReportFileKind,
): Promise<ShareOutcome> => {
  const file = reportFile(task.taskNo, kind);
  const available = await deps.isAvailable().catch(() => false);
  if (!available && kind === 'pdf') throw new ShareUnavailableError();
  const content = await deps.download(kind);
  if (isEmpty(content)) throw new ApiError(502, 'BAD_RESPONSE', 'Empty report file');
  if (!available) {
    // هنا CSV حتماً (PDF خرج أعلاه) فالمحتوى نص. CSV for certain here (PDF left above), so the content is text.
    await deps.shareText(file.name, content as string);
    return 'text';
  }
  let uri: string;
  try {
    uri = await deps.writeFile(file.name, content);
  } catch (e) {
    // تعذّرت الكتابة: CSV نصاً خير من لا شيء، وPDF لا بديل له. Write failed: CSV as text beats nothing; PDF has no fallback.
    if (kind === 'pdf') throw e;
    await deps.shareText(file.name, content as string);
    return 'text';
  }
  await deps.shareFile(uri, file);
  return 'file';
};

// رسالة المشاركة: 404 على PDF تعني غالباً أن الخادم لم يتحه بعد، لا أن المهمة مفقودة. A 404 on PDF usually means the server does not serve it yet, not that the task is missing.
export const shareErrorMessage = (e: unknown, kind: ReportFileKind): string => {
  if (e instanceof ShareUnavailableError)
    return 'مشاركة الملفات غير متاحة في هذا البناء من التطبيق، حدّث التطبيق ثم حاول';
  if (kind === 'pdf' && e instanceof ApiError && e.status === 404)
    return 'تقرير PDF غير متاح بعد من الخادم، شارك CSV بدلاً منه';
  return reportErrorMessage(e);
};
