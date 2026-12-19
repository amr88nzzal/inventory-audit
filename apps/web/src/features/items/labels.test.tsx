import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeServer, ok, renderApp, user } from '../../test/helpers';
import { buildLabels, buildLabelsHtml } from './BarcodeLabelsModal';
import type { Item } from './types';

afterEach(() => vi.unstubAllGlobals());

const ITEM: Item = {
  id: 'i1',
  barcode: '6281000000011',
  sku: 'WATER-330',
  name: 'مياه 330 مل',
  price: '1.5000',
  supplier: null,
  category: null,
  accountNo: null,
  baseUnit: 'قارورة',
  tolerancePct: null,
  active: true,
  source: 'manual',
  importHidden: false,
  version: 1,
  units: [
    { id: 'u1', name: 'صندوق', factor: '24.000', barcode: '6281000000028' },
    { id: 'u2', name: 'ربطة', factor: '6', barcode: null },
  ],
  barcodes: [],
  createdAt: '2026-01-01T00:00:00Z',
};

describe('buildLabels', () => {
  it('includes the pack-unit barcode with its factor, repeated per copy', () => {
    const labels = buildLabels([ITEM], { includePackUnits: true, copies: 2, showPrice: false });
    expect(labels).toHaveLength(4);
    expect(labels.map((l) => l.barcode)).toEqual([
      '6281000000011',
      '6281000000028',
      '6281000000011',
      '6281000000028',
    ]);
    const pack = labels[1]!;
    expect(pack.unitName).toBe('صندوق');
    expect(pack.factor).toBe('24');
    expect(pack.widths).not.toBeNull();
    expect(labels[0]?.unitName).toBeNull();
    // السعر مخفي ما لم يُطلب. The price stays hidden unless asked for.
    expect(labels.every((l) => l.price === null)).toBe(true);
  });

  it('can drop pack units, clamps copies to 1–20, and shows the price on request', () => {
    expect(buildLabels([ITEM], { includePackUnits: false, copies: 1, showPrice: true })).toEqual([
      expect.objectContaining({ barcode: ITEM.barcode, price: '1.5000' }),
    ]);
    expect(
      buildLabels([ITEM], { includePackUnits: false, copies: 99, showPrice: false }),
    ).toHaveLength(20);
    expect(
      buildLabels([ITEM], { includePackUnits: false, copies: 0, showPrice: false }),
    ).toHaveLength(1);
  });

  it('a non-ASCII barcode yields no widths instead of throwing', () => {
    const labels = buildLabels([{ ...ITEM, barcode: 'باركود-١', units: [] }], {
      includePackUnits: true,
      copies: 1,
      showPrice: false,
    });
    expect(labels[0]?.widths).toBeNull();
    const html = buildLabelsHtml(labels, '50x30', { dir: 'rtl', unencodable: 'بلا شرائط' });
    expect(html).toContain('باركود-١');
    expect(html).toContain('بلا شرائط');
    expect(html).not.toContain('<svg');
  });

  it('the print document carries mm sizes, @page, bars, code text and the pack unit', () => {
    const labels = buildLabels([ITEM], { includePackUnits: true, copies: 1, showPrice: true });
    const html = buildLabelsHtml(labels, '50x30', { dir: 'rtl', unencodable: 'x' });
    expect(html).toContain('@page { size: 50mm 30mm; margin: 0; }');
    expect(html).toContain('width: 50mm');
    expect(html).toContain('<svg');
    expect(html).toContain('6281000000011');
    expect(html).toContain('صندوق ×24');
    expect(html).toContain('WATER-330');
    expect(buildLabelsHtml(labels, 'a4', { dir: 'ltr', unencodable: 'x' })).toContain(
      '@page { size: A4; margin: 10mm; }',
    );
  });
});

describe('labels from the items page', () => {
  const session = () =>
    fakeServer({
      'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
      'GET /auth/me': () => ok(user()),
      'GET /permissions/mine': () => ok({ permissions: ['inventory.item.read'] }),
      'GET /items?page=1&pageSize=25&sort=name&dir=asc': () => ({
        body: { data: [ITEM], meta: { page: 1, pageSize: 25, total: 1, totalPages: 1 } },
      }),
    });

  it('opens the modal for the current page and prints into a new window', async () => {
    session();
    let written = '';
    const print = vi.fn();
    vi.stubGlobal(
      'open',
      vi.fn(() => ({
        document: {
          open: vi.fn(),
          write: (html: string) => {
            written = html;
          },
          close: vi.fn(),
        },
        focus: vi.fn(),
        print,
      })),
    );
    await renderApp('/items');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'طباعة ملصقات' }));
    expect(await screen.findByText(/صفحة العرض الحالية \(1 صنف\)/)).toBeInTheDocument();
    // الأساسي + صندوق التعبئة. The base label plus the pack carton.
    expect(screen.getByText('إجمالي الملصقات: 2')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'طباعة' }));
    expect(print).toHaveBeenCalledTimes(1);
    expect(written).toContain('6281000000028');
    expect(written).toContain('صندوق ×24');
  });

  it('a blocked print window is explained, not silent', async () => {
    session();
    vi.stubGlobal(
      'open',
      vi.fn(() => null),
    );
    await renderApp('/items');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'طباعة ملصقات' }));
    await u.click(await screen.findByRole('button', { name: 'طباعة' }));
    expect(await screen.findByText(/حجب المتصفح نافذة الطباعة/)).toBeInTheDocument();
  });
});
