// عميل الـ API: التوكن في الذاكرة فقط، والتحديث بكوكي httpOnly يرسله المتصفح وحده.
// API client: the access token lives in memory only; refresh uses an httpOnly cookie the browser sends by itself.
const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let accessToken: string | null = null;
let onSessionLost: (() => void) | null = null;
export const setAccessToken = (token: string | null): void => {
  accessToken = token;
};
export const getAccessToken = (): string | null => accessToken;
// يُنادى حين يفشل التحديث (انتهت الجلسة)، فتعيد الواجهة المستخدم لشاشة الدخول.
// Called when refresh fails (the session ended), so the UI sends the user back to sign-in.
export const setSessionLostHandler = (fn: (() => void) | null): void => {
  onSessionLost = fn;
};

export interface Envelope<T> {
  data: T;
  meta: Record<string, unknown>;
}

const parse = async (res: Response): Promise<unknown> => {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

// اسم الملف من Content-Disposition، بصيغتيه العادية والمشفّرة UTF-8 (أسماء عربية).
// The filename from Content-Disposition, in both its plain and UTF-8-encoded forms (Arabic names).
const dispositionFilename = (header: string | null): string | undefined => {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header ?? '')?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // اسم مشوّه: نرجع للصيغة العادية. A mangled name: fall back to the plain form.
    }
  }
  return /filename="?([^";]+)"?/.exec(header ?? '')?.[1];
};

const toError = (status: number, body: unknown): ApiError => {
  const e = (body as { error?: Record<string, unknown> } | null)?.error;
  return new ApiError(
    status,
    typeof e?.['code'] === 'string' ? e['code'] : 'HTTP_ERROR',
    typeof e?.['message'] === 'string' ? e['message'] : `HTTP ${status}`,
    e?.['details'],
    typeof e?.['requestId'] === 'string' ? e['requestId'] : undefined,
  );
};

// تحديث واحد في الطيران مهما تزاحمت الطلبات (التوكن الدوّار لا يحتمل استعمالين).
// One refresh in flight no matter how many requests race (a rotating token cannot be used twice).
let refreshing: Promise<boolean> | null = null;
export const refreshSession = (): Promise<boolean> => {
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) return false;
      const body = (await parse(res)) as Envelope<{ accessToken: string }> | null;
      if (!body?.data.accessToken) return false;
      accessToken = body.data.accessToken;
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
};

export interface RequestOptions {
  method?: string;
  body?: unknown;
  // جسم نصي خام (مثل CSV) بدل JSON. A raw text body (e.g. CSV) instead of JSON.
  text?: { content: string; type: string };
  headers?: Record<string, string>;
  // لا محاولة تحديث عند 401 (مسارات الدخول نفسها). No refresh attempt on 401 (the sign-in routes themselves).
  auth?: boolean;
  // تنزيل نص خام (مثل CSV): data = النص، وmeta.filename من Content-Disposition. Download raw text (e.g. CSV): data = the text, meta.filename from Content-Disposition.
  raw?: boolean;
  // ملف ثنائي (صورة): data = Blob. A binary file (an image): data = a Blob.
  blob?: boolean;
  // جسم ثنائي خام (رفع صورة). A raw binary body (an image upload).
  file?: Blob;
}

export const request = async <T>(
  path: string,
  options: RequestOptions = {},
  retried = false,
): Promise<Envelope<T>> => {
  const {
    method = 'GET',
    body,
    text,
    headers = {},
    auth = true,
    raw = false,
    blob = false,
    file,
  } = options;
  const h: Record<string, string> = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (text) h['content-type'] = text.type;
  if (file) h['content-type'] = file.type;
  if (auth && accessToken) h['authorization'] = `Bearer ${accessToken}`;
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'include',
      headers: h,
      ...(file
        ? { body: file }
        : text
          ? { body: text.content }
          : body !== undefined
            ? { body: JSON.stringify(body) }
            : {}),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Network error');
  }
  if (res.status === 401 && auth && !retried) {
    if (await refreshSession()) return request<T>(path, options, true);
    setAccessToken(null);
    onSessionLost?.();
  }
  if (raw && res.ok) {
    const name = dispositionFilename(res.headers.get('content-disposition'));
    return { data: (await res.text()) as T, meta: { filename: name ?? 'download.csv' } };
  }
  if (blob && res.ok)
    return {
      data: (await res.blob()) as T,
      meta: { filename: dispositionFilename(res.headers.get('content-disposition')) },
    };
  const parsed = await parse(res);
  if (!res.ok) throw toError(res.status, parsed);
  return (parsed ?? { data: null, meta: {} }) as Envelope<T>;
};

export const api = {
  get: <T>(path: string) => request<T>(path),
  download: (path: string) => request<string>(path, { raw: true }),
  // تنزيل ملف ثنائي (تقارير/قوالب Excel) بالتوكن، مع اسم الملف من الخادم؛ الأخطاء ApiError كالمعتاد.
  // Download a binary file (Excel reports/templates) with the token, filename from the server; errors are ApiError as usual.
  downloadFile: async (path: string): Promise<{ data: Blob; filename: string }> => {
    const r = await request<Blob>(path, { blob: true });
    const name = r.meta['filename'];
    return { data: r.data, filename: typeof name === 'string' && name ? name : 'download.xlsx' };
  },
  // الصور خلف التوكن فلا تصلح <img src> مباشرة؛ نجلبها بالتوكن ونعرضها برابط محلي.
  // Images sit behind the token so a plain <img src> cannot load them; fetch with the token and show a local URL.
  blob: (path: string) => request<Blob>(path, { blob: true }),
  post: <T>(path: string, body?: unknown, options: RequestOptions = {}) =>
    request<T>(path, { ...options, method: 'POST', body: body ?? {} }),
  postText: <T>(path: string, content: string, type = 'text/csv') =>
    request<T>(path, { method: 'POST', text: { content, type } }),
  upload: <T>(path: string, file: Blob) => request<T>(path, { method: 'POST', file }),
  patch: <T>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: 'PUT', body }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};
