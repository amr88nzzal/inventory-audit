import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

const counts = {
  warehouses: { created: 1, updated: 0, unchanged: 0 },
  units: { created: 2, updated: 0, unchanged: 1 },
  categories: { created: 1, updated: 0, unchanged: 0 },
  suppliers: { created: 1, updated: 0, unchanged: 0 },
  items: { created: 3, updated: 1, unchanged: 0, deactivated: 0 },
  conflicts: [{ barcode: '999', itemCode: 'CLASH', reason: 'الباركود مستعمل لصنف محلي آخر' }],
  skipped: [],
};
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    'GET /pos-sync/connection': () =>
      ok({
        configured: true,
        baseUrl: 'https://pos.example.com',
        hasApiKey: true,
        apiKeyHint: '9876',
        enabled: true,
        tenantName: 'متجر تجريبي',
        lastTestAt: null,
        lastTestOk: null,
        lastSyncAt: null,
        lastStatus: null,
      }),
    'GET /pos-sync/runs': () => ok([]),
    'GET /tasks?status=draft&pageSize=100': () => ok([]),
    ...extra,
  });

describe('POS sync screen', () => {
  it('shows settings with the key hint only, previews differences and conflicts', async () => {
    session(['inventory.pos.configure', 'inventory.pos.sync'], {
      'POST /pos-sync/preview': () => ok(counts),
    });
    await renderApp('/pos-sync');
    expect(await screen.findByRole('heading', { name: 'ربط نقطة البيع' })).toBeInTheDocument();
    expect(await screen.findByDisplayValue('https://pos.example.com')).toBeInTheDocument();
    expect(screen.getByText(/ينتهي بـ 9876/)).toBeInTheDocument();
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: 'معاينة الفروقات' }));
    expect(await screen.findByText(/CLASH — 999/)).toBeInTheDocument();
    expect(screen.getByText('الأصناف')).toBeInTheDocument();
  });

  it('a sync-only user sees no settings form', async () => {
    session(['inventory.pos.sync']);
    await renderApp('/pos-sync');
    expect(await screen.findByRole('heading', { name: 'ربط نقطة البيع' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/رابط نقطة البيع/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'تطبيق المزامنة' })).toBeInTheDocument();
  });
});
