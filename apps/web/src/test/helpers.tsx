import { DirectionProvider, MantineProvider, createTheme } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { vi } from 'vitest';
import { App } from '../App';
import { setAccessToken } from '../api/client';
import { AuthProvider } from '../auth/AuthProvider';
import { i18n, setupI18n } from '../i18n';
import { theme } from '../theme';

// محاكاة الخادم: جدول مسارات → استجابة؛ قد يعيد المعالج Promise لتأجيل الرد (محاكاة بطء الشبكة).
// A fake server: a route table → a response; a handler may return a Promise to defer the reply (slow network).
export type HandlerResult = {
  status?: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
};
export type Handler = (body: unknown, init: RequestInit) => HandlerResult | Promise<HandlerResult>;
export const fakeServer = (routes: Record<string, Handler>) => {
  const calls: { key: string; body: unknown }[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const path = String(url).replace('/api/v1', '');
    const key = `${init.method ?? 'GET'} ${path}`;
    // الجسم JSON عادةً، ونص خام لمسارات CSV. The body is usually JSON, raw text for CSV routes.
    let body: unknown;
    if (init.body) {
      try {
        body = JSON.parse(String(init.body)) as unknown;
      } catch {
        body = String(init.body);
      }
    }
    calls.push({ key, body });
    const h = routes[key];
    if (!h)
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: key } }), {
        status: 404,
      });
    const out = await h(body, init);
    // نص خام (CSV) بدل JSON. Raw text (CSV) instead of JSON.
    if (out.text !== undefined)
      return new Response(out.text, { status: out.status ?? 200, headers: out.headers ?? {} });
    return new Response(JSON.stringify(out.body ?? { data: null, meta: {} }), {
      status: out.status ?? 200,
    });
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fn };
};

export const ok = (data: unknown) => ({ body: { data, meta: {} } });
export const fail = (status: number, code: string) => ({
  status,
  body: { error: { code, status, message: code, details: null, requestId: 'r' } },
});
export const user = (over: Record<string, unknown> = {}) => ({
  id: 'u1',
  companyId: 'c1',
  username: 'demo.admin',
  displayName: 'مدير تجريبي',
  mustChangePassword: false,
  ...over,
});

// بلا انتقال للنافذة في الاختبارات: انتقال Mantine مع مهلة waitFor الافتراضية (1000ms) كان مصدر تقلّب تحت الحمل.
// No modal transition in tests: Mantine's transition plus waitFor's default 1000ms timeout flaked under load.
const testTheme = createTheme({
  ...theme,
  components: {
    Modal: { defaultProps: { transitionProps: { duration: 0 } } },
  },
});

export const renderApp = async (path = '/', lang: 'ar' | 'en' = 'ar') => {
  setAccessToken(null);
  await setupI18n(lang);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const history = createMemoryHistory({ initialEntries: [path] });
  return render(
    <I18nextProvider i18n={i18n}>
      <DirectionProvider initialDirection={lang === 'ar' ? 'rtl' : 'ltr'} detectDirection={false}>
        <MantineProvider theme={testTheme} defaultColorScheme="light">
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <App history={history} />
            </AuthProvider>
          </QueryClientProvider>
        </MantineProvider>
      </DirectionProvider>
    </I18nextProvider>,
  );
};
