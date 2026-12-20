import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

const created: string[] = [];
const revoked: string[] = [];
beforeEach(() => {
  created.length = 0;
  revoked.length = 0;
  URL.createObjectURL = vi.fn(() => {
    const u = `blob:photo-${created.length}`;
    created.push(u);
    return u;
  });
  URL.revokeObjectURL = vi.fn((u: string) => void revoked.push(u));
});
afterEach(() => vi.unstubAllGlobals());

const pending = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  barcode: '6290001',
  name: 'مادة جديدة',
  price: '12.5',
  note: 'على الرف الثاني',
  productPhotoId: 'f1',
  barcodePhotoId: 'f2',
  status: 'pending',
  itemId: null,
  quantity: null,
  unitName: null,
  taskId: null,
  taskNo: null,
  taskTitle: null,
  locationId: null,
  locationCode: null,
  locationName: null,
  supplier: null,
  category: null,
  accountNo: null,
  reviewNote: null,
  reviewedAt: null,
  version: 3,
  createdAt: '2026-11-30T10:00:00Z',
  createdByName: 'سامي',
  ...over,
});
const meta = (total = 1) => ({ page: 1, pageSize: 25, total, totalPages: 1 });
const LIST = 'GET /pending-items?page=1&pageSize=25&status=pending';
const PHOTO = { text: 'jpegbytes', headers: { 'content-type': 'image/jpeg' } };
const REVIEWER = [
  'inventory.pending_item.read',
  'inventory.pending_item.review',
  'inventory.item.create',
];
const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    [LIST]: () => ({ body: { data: [pending()], meta: meta() } }),
    'GET /files/f1': () => PHOTO,
    'GET /files/f2': () => PHOTO,
    ...extra,
  });
const openRow = async () => {
  await renderApp('/pending-items');
  await userEvent.setup().click(await screen.findByRole('button', { name: '6290001' }));
  return screen.findByRole('dialog', { name: /مراجعة المادة/ });
};

describe('list', () => {
  it('shows registrations awaiting a decision by default, with a nav item', async () => {
    session(REVIEWER);
    await renderApp('/pending-items');
    expect(await screen.findByRole('button', { name: '6290001' })).toBeInTheDocument();
    expect(screen.getByText('مادة جديدة')).toBeInTheDocument();
    expect(screen.getByText('سامي')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'المواد غير المعرّفة' })).toBeInTheDocument();
  });

  it('no nav item without the read permission', async () => {
    session(['inventory.item.read']);
    await renderApp('/');
    await screen.findByRole('link', { name: 'الأصناف' });
    expect(screen.queryByRole('link', { name: 'المواد غير المعرّفة' })).not.toBeInTheDocument();
  });

  it('the status filter lives in the URL: "all" drops the status parameter', async () => {
    const server = session(REVIEWER, {
      'GET /pending-items?page=1&pageSize=25': () => ({
        body: { data: [pending({ status: 'approved' })], meta: meta() },
      }),
    });
    await renderApp('/pending-items');
    await screen.findByRole('button', { name: '6290001' });
    const u = userEvent.setup();
    await u.click(
      screen.getAllByLabelText('الحالة').find((e) => e.getAttribute('role') === 'combobox')!,
    );
    await u.click(await screen.findByRole('option', { name: 'الكل', hidden: true }));
    await waitFor(() =>
      expect(server.calls.some((c) => c.key === 'GET /pending-items?page=1&pageSize=25')).toBe(
        true,
      ),
    );
    expect(
      await screen.findByText('معتمدة', { selector: '.mantine-Badge-label' }),
    ).toBeInTheDocument();
  });

  it('an empty state is shown', async () => {
    session(REVIEWER, { [LIST]: () => ({ body: { data: [], meta: meta(0) } }) });
    await renderApp('/pending-items');
    expect(await screen.findByText('لا مواد في هذه الحالة')).toBeInTheDocument();
  });

  it('back closes the review and returns to the list instead of leaving the page', async () => {
    session(REVIEWER);
    const dialog = await openRow();
    expect(dialog).toBeInTheDocument();
    expect(window.history.state).toMatchObject({ pendingReview: 'p1' });
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '6290001' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'المواد غير المعرّفة' })).toBeInTheDocument();
  });

  it('does not repeat the barcode as the name and keeps the full status badge', async () => {
    const long = 'https://bit.ly/47niyTW?r=qr';
    session(REVIEWER, {
      [LIST]: () => ({ body: { data: [pending({ barcode: long, name: long })], meta: meta() } }),
    });
    await renderApp('/pending-items');
    expect(await screen.findAllByText(long)).toHaveLength(1);
    expect(
      screen.getByText('بانتظار القرار', { selector: '.mantine-Badge-label' }),
    ).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    session(REVIEWER);
    const { container } = await renderApp('/pending-items');
    await screen.findByRole('button', { name: '6290001' });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('review modal', () => {
  it('loads both photos with the token as local URLs and revokes them on close', async () => {
    const server = session(REVIEWER);
    const dialog = await openRow();
    expect(await within(dialog).findByAltText('صورة المنتج')).toHaveAttribute(
      'src',
      'blob:photo-0',
    );
    expect(await within(dialog).findByAltText('صورة الباركود')).toBeInTheDocument();
    expect(within(dialog).getByText('على الرف الثاني')).toBeInTheDocument();
    expect(server.calls.filter((c) => c.key.startsWith('GET /files/'))).toHaveLength(2);
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'إغلاق النافذة' }));
    await waitFor(() => expect(revoked.length).toBe(2));
  });

  it('shows a placeholder when there is no photo and a message when loading fails', async () => {
    session(REVIEWER, {
      [LIST]: () => ({
        body: { data: [pending({ productPhotoId: null })], meta: meta() },
      }),
      'GET /files/f2': () => fail(404, 'NOT_FOUND'),
    });
    const dialog = await openRow();
    expect(within(dialog).getByText('لا صورة')).toBeInTheDocument();
    expect(await within(dialog).findByText('تعذّر تحميل الصورة')).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    session(REVIEWER);
    const dialog = await openRow();
    await within(dialog).findByAltText('صورة المنتج');
    // ترويسة النافذة تُعدّ banner عند فحصها منفردة. The modal header reads as a banner when scanned alone.
    expect(
      await axe(dialog, { rules: { 'landmark-no-duplicate-banner': { enabled: false } } }),
    ).toHaveNoViolations();
  });
});

describe('approve', () => {
  it('confirms with the impact, then sends the corrected data with the version', async () => {
    const server = session(REVIEWER, {
      'POST /pending-items/p1/approve': () => ok(pending({ status: 'approved', version: 4 })),
    });
    const dialog = await openRow();
    const u = userEvent.setup();
    const name = within(dialog).getByLabelText('الاسم');
    await u.clear(name);
    await u.type(name, 'اسم مصحّح');
    await u.clear(within(dialog).getByLabelText('السعر'));
    await u.type(within(dialog).getByLabelText('السعر'), '9.75');
    await u.type(within(dialog).getByLabelText('الفئة'), 'مشروبات');
    await u.click(within(dialog).getByRole('button', { name: 'اعتماد وإنشاء الصنف' }));
    const confirm = await screen.findByRole('dialog', { name: 'اعتماد المادة' });
    expect(confirm).toHaveTextContent('6290001');
    expect(confirm).toHaveTextContent('لا يمكن التراجع');
    expect(server.calls.some((c) => c.key === 'POST /pending-items/p1/approve')).toBe(false);
    await u.click(within(confirm).getByRole('button', { name: 'اعتماد وإنشاء الصنف' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === 'POST /pending-items/p1/approve')?.body).toEqual({
        version: 3,
        name: 'اسم مصحّح',
        price: '9.75',
        category: 'مشروبات',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('an emptied price is sent as null (no price)', async () => {
    const server = session(REVIEWER, {
      'POST /pending-items/p1/approve': () => ok(pending({ status: 'approved' })),
    });
    const dialog = await openRow();
    const u = userEvent.setup();
    await u.clear(within(dialog).getByLabelText('السعر'));
    await u.click(within(dialog).getByRole('button', { name: 'اعتماد وإنشاء الصنف' }));
    const confirm = await screen.findByRole('dialog', { name: 'اعتماد المادة' });
    await u.click(within(confirm).getByRole('button', { name: 'اعتماد وإنشاء الصنف' }));
    await waitFor(() =>
      expect(
        (
          server.calls.find((c) => c.key === 'POST /pending-items/p1/approve')?.body as {
            price: unknown;
          }
        ).price,
      ).toBeNull(),
    );
  });

  it('refuses an invalid price locally without confirming', async () => {
    const server = session(REVIEWER);
    const dialog = await openRow();
    const u = userEvent.setup();
    await u.clear(within(dialog).getByLabelText('السعر'));
    await u.type(within(dialog).getByLabelText('السعر'), '-3');
    await u.click(within(dialog).getByRole('button', { name: 'اعتماد وإنشاء الصنف' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('تحقق من الاسم والسعر');
    expect(screen.queryByRole('dialog', { name: 'اعتماد المادة' })).not.toBeInTheDocument();
    expect(server.calls.some((c) => c.key.endsWith('/approve'))).toBe(false);
  });

  it.each([
    ['ALREADY_REVIEWED', 'سبق اتخاذ القرار'],
    ['VERSION_CONFLICT', 'عدّل أحد غيرك'],
    ['BARCODE_TAKEN', 'صار لهذا الباركود صنف'],
  ])('maps %s to a clear message and keeps the dialog open', async (code, text) => {
    session(REVIEWER, { 'POST /pending-items/p1/approve': () => fail(409, code) });
    const dialog = await openRow();
    const u = userEvent.setup();
    await u.click(within(dialog).getByRole('button', { name: 'اعتماد وإنشاء الصنف' }));
    const confirm = await screen.findByRole('dialog', { name: 'اعتماد المادة' });
    await u.click(within(confirm).getByRole('button', { name: 'اعتماد وإنشاء الصنف' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(text);
  });
});

describe('reject', () => {
  it('needs a reason, confirms, then sends it with the version', async () => {
    const server = session(REVIEWER, {
      'POST /pending-items/p1/reject': () => ok(pending({ status: 'rejected' })),
    });
    const dialog = await openRow();
    const u = userEvent.setup();
    await u.click(within(dialog).getByRole('button', { name: 'رفض' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('اكتب سبب الرفض');
    expect(screen.queryByRole('dialog', { name: 'رفض المادة' })).not.toBeInTheDocument();
    await u.type(within(dialog).getByLabelText('سبب الرفض'), 'منتج خارجي');
    await u.click(within(dialog).getByRole('button', { name: 'رفض' }));
    const confirm = await screen.findByRole('dialog', { name: 'رفض المادة' });
    await u.click(within(confirm).getByRole('button', { name: 'رفض' }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.key === 'POST /pending-items/p1/reject')?.body).toEqual({
        version: 3,
        reason: 'منتج خارجي',
      }),
    );
  });
});

describe('permissions and final state', () => {
  it('a reader without review sees the data but no decision form', async () => {
    session(['inventory.pending_item.read']);
    const dialog = await openRow();
    expect(within(dialog).getByText('لا تملك صلاحية القرار في هذه المادة.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'رفض' })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('الاسم')).not.toBeInTheDocument();
  });

  it('a reviewer without item.create can reject but not approve, with the reason shown', async () => {
    session(['inventory.pending_item.read', 'inventory.pending_item.review']);
    const dialog = await openRow();
    expect(within(dialog).getByRole('button', { name: 'اعتماد وإنشاء الصنف' })).toBeDisabled();
    expect(within(dialog).getByText(/صلاحية إنشاء الأصناف/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'رفض' })).toBeEnabled();
  });

  it('a decided registration is read-only and shows the rejection reason', async () => {
    session(REVIEWER, {
      [LIST]: () => ({
        body: {
          data: [pending({ status: 'rejected', reviewNote: 'منتج خارجي' })],
          meta: meta(),
        },
      }),
    });
    const dialog = await openRow();
    expect(within(dialog).getByText('سبب الرفض: منتج خارجي')).toBeInTheDocument();
    expect(within(dialog).getByText('القرار نهائي ولا يُعدَّل.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'رفض' })).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: 'اعتماد وإنشاء الصنف' }),
    ).not.toBeInTheDocument();
  });
});
