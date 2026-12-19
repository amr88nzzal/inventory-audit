import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeServer, ok, renderApp, user } from '../../test/helpers';
import type { Handler } from '../../test/helpers';

afterEach(() => vi.unstubAllGlobals());

const REPORT = {
  mode: 'preview',
  totalRows: 5,
  validRows: 4,
  created: 3,
  updated: 1,
  unchanged: 0,
  hidden: 2,
  restored: 1,
  aliasesAdded: 7,
  skipped: 0,
  errorsTotal: 1,
  errors: [{ line: 4, field: 'price', code: 'INVALID_VALUE', message: 'Invalid' }],
  errorsTruncated: false,
  ignoredColumns: ['color'],
};
const CLEAN = {
  ...REPORT,
  errorsTotal: 0,
  errors: [],
  validRows: 5,
  created: 4,
  ignoredColumns: [],
};
const CSV = 'barcode,name\n1,a\n2,b\n';
const IMPORT = ['inventory.item.read', 'inventory.item.import'];

const session = (permissions: string[], extra: Record<string, Handler> = {}) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
    'GET /items?page=1&pageSize=25&sort=name&dir=asc': () => ({
      body: { data: [], meta: { page: 1, pageSize: 25, total: 0, totalPages: 1 } },
    }),
    ...extra,
  });
const upload = async (u: ReturnType<typeof userEvent.setup>, name = 'items.csv', body = CSV) => {
  await screen.findByText('ملف CSV أو Excel');
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await u.upload(input, new File([body], name, { type: 'text/csv' }));
};
// حقل Mantine Select يظهر بتسميته مرتين (الحقل والقائمة): نأخذ الأول. A Mantine Select shows its label twice (field and list): take the first.
const pickField = async (label: string | RegExp) =>
  (await screen.findAllByLabelText(label)).find((e) => e.tagName === 'INPUT') as HTMLInputElement;
// يفتح القائمة ويختار الخيار من قائمة هذا الحقل وحدها (aria-labelledby). Opens the list and picks from this field's own list (aria-labelledby).
const choose = async (
  u: ReturnType<typeof userEvent.setup>,
  label: string | RegExp,
  option: string,
) => {
  const input = await pickField(label);
  await u.click(input);
  const labelId = input.labels?.[0]?.id ?? '';
  const list = document.querySelector<HTMLElement>(
    `[role="listbox"][aria-labelledby="${labelId}"]`,
  )!;
  await u.click(within(list).getByText(option));
};
const posts = (calls: { key: string; body: unknown }[]) =>
  calls.filter((c) => c.key.startsWith('POST /items/import'));

describe('items import', () => {
  it('hides the entry link without the import permission', async () => {
    session(['inventory.item.read']);
    await renderApp('/items');
    await screen.findByRole('heading', { name: 'الأصناف' });
    expect(screen.queryByRole('link', { name: 'استيراد CSV أو Excel' })).not.toBeInTheDocument();
  });

  it('sends a user without the permission from the import page back to the list', async () => {
    session(['inventory.item.read']);
    await renderApp('/items/import');
    expect(await screen.findByRole('heading', { name: 'الأصناف' })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'استيراد الأصناف من CSV أو Excel' }),
    ).not.toBeInTheDocument();
  });

  it('shows the entry link with the permission', async () => {
    session(IMPORT);
    await renderApp('/items');
    expect(await screen.findByRole('link', { name: 'استيراد CSV أو Excel' })).toHaveAttribute(
      'href',
      '/items/import',
    );
  });

  it('the import page has no a11y violations', async () => {
    session(IMPORT);
    const { container } = await renderApp('/items/import');
    expect(
      await screen.findByRole('heading', { name: 'استيراد الأصناف من CSV أو Excel' }),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('downloads the template without calling the server', async () => {
    const server = session(IMPORT);
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await renderApp('/items/import');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'تنزيل القالب' }));
    expect(create).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalled();
    expect(server.calls.some((c) => c.key.includes('template'))).toBe(false);
    click.mockRestore();
  });

  it('rejects a wrong extension before any request, and keeps preview disabled', async () => {
    const server = session(IMPORT);
    await renderApp('/items/import');
    const u = userEvent.setup({ applyAccept: false });
    await upload(u, 'items.pdf');
    expect(await screen.findByText('اختر ملفاً بصيغة CSV أو Excel (.xlsx)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'معاينة' })).toBeDisabled();
    expect(posts(server.calls)).toHaveLength(0);
  });

  it('previews as raw CSV text, lists row errors, and blocks apply until errors are fixed or skipped', async () => {
    const server = session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false': () => ok(REPORT),
      'POST /items/import?mode=preview&skipInvalid=true': () => ok({ ...REPORT, skipped: 1 }),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await upload(u);
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    expect(await screen.findByText('قيمة غير صالحة')).toBeInTheDocument();
    expect(posts(server.calls)[0]?.body).toBe(CSV);
    expect(screen.getByText(/color/)).toBeInTheDocument();
    // عدد الباركودات البديلة ضمن الإحصاءات. The alternative-barcode count is among the stats.
    expect(screen.getByText('باركودات بديلة ستُضاف').parentElement).toHaveTextContent('7');
    expect(screen.getByRole('button', { name: 'تطبيق الاستيراد' })).toBeDisabled();
    expect(screen.getByText(/صحّحها أو فعّل/)).toBeInTheDocument();

    await u.click(screen.getByLabelText(/تجاوز الصفوف الخاطئة/));
    // تغيير الخيار يبطل المعاينة القديمة. Toggling voids the old preview.
    expect(screen.queryByText('قيمة غير صالحة')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'تطبيق الاستيراد' })).toBeDisabled();
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    await screen.findByText('قيمة غير صالحة');
    expect(posts(server.calls).at(-1)?.key).toBe(
      'POST /items/import?mode=preview&skipInvalid=true',
    );
    expect(screen.getByRole('button', { name: 'تطبيق الاستيراد' })).toBeEnabled();
  });

  it('apply needs a confirmation that states the impact; cancel writes nothing; confirm applies once', async () => {
    const server = session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false': () => ok(CLEAN),
      'POST /items/import?mode=apply&skipInvalid=false': () => ok({ ...CLEAN, mode: 'apply' }),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await upload(u);
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    await u.click(await screen.findByRole('button', { name: 'تطبيق الاستيراد' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('سيُنشأ 4 صنف ويُحدَّث 1 صنف');
    await u.click(within(dialog).getByRole('button', { name: 'إلغاء' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posts(server.calls).filter((c) => c.key.includes('mode=apply'))).toHaveLength(0);

    await u.click(screen.getByRole('button', { name: 'تطبيق الاستيراد' }));
    await u.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'تطبيق الاستيراد' }),
    );
    expect(await screen.findByText('تم الاستيراد')).toBeInTheDocument();
    expect(posts(server.calls).filter((c) => c.key.includes('mode=apply'))).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'عرض الأصناف' })).toBeInTheDocument();
  });

  it('shows translated file-level errors, never the server text', async () => {
    session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false': () =>
        fail(422, 'IMPORT_MISSING_COLUMNS'),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await upload(u);
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('أعمدة إلزامية ناقصة');
    expect(screen.queryByText('IMPORT_MISSING_COLUMNS')).not.toBeInTheDocument();
  });

  it('an apply refused for invalid rows shows the report that came with the refusal', async () => {
    session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false': () => ok({ ...CLEAN, errorsTotal: 0 }),
      'POST /items/import?mode=apply&skipInvalid=false': () => ({
        status: 422,
        body: {
          error: {
            code: 'IMPORT_INVALID',
            status: 422,
            message: 'x',
            details: REPORT,
            requestId: 'r',
          },
        },
      }),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await upload(u);
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    await u.click(await screen.findByRole('button', { name: 'تطبيق الاستيراد' }));
    await u.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'تطبيق الاستيراد' }),
    );
    expect(await screen.findByText('قيمة غير صالحة')).toBeInTheDocument();
    expect((await screen.findAllByText(/ولم يُكتب شيء/)).length).toBeGreaterThan(0);
  });

  it('advanced: reads Windows-1256 with a semicolon delimiter and posts a canonical CSV', async () => {
    const server = session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false': () => ok(CLEAN),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    // «مثال» بترميز Windows-1256 بعد `1;`. "مثال" in Windows-1256 after `1;`.
    const head = new TextEncoder().encode('code;title\n1;');
    const bytes = new Uint8Array([...head, 0xe3, 0xcb, 0xc7, 0xe1, 0x0a]);
    await screen.findByText('ملف CSV أو Excel');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await u.upload(input, new File([bytes], 'items.csv', { type: 'text/csv' }));
    await u.click(screen.getByRole('checkbox', { name: 'خيارات متقدمة' }));
    // الترميز. Encoding.
    await choose(u, 'ترميز الملف', 'Windows-1256 (عربي قديم)');
    // لا تعرّف تلقائي لـ code/title فيُطلب التعيين ويبقى التطبيق مغلقاً. No auto match for code/title: mapping is required and preview stays off.
    expect(await screen.findByText(/حدّد العمود المقابل/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'معاينة' })).toBeDisabled();
    await choose(u, /الباركود/, 'code');
    await choose(u, /الاسم/, 'title');
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    await waitFor(() => expect(posts(server.calls)).toHaveLength(1));
    const body = String(posts(server.calls)[0]?.body);
    expect(body).toContain('barcode,name');
    expect(body).toContain('1,مثال');
  });

  it('advanced: without a header row the columns are numbered and every row is data', async () => {
    const server = session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false': () => ok(CLEAN),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await upload(u, 'items.csv', '1,a\n2,b\n');
    await u.click(screen.getByRole('checkbox', { name: 'خيارات متقدمة' }));
    await u.click(await screen.findByRole('checkbox', { name: 'الصف الأول عناوين أعمدة' }));
    expect(await screen.findByText('عدد الصفوف: 2')).toBeInTheDocument();
    await choose(u, /الباركود/, '#1');
    await choose(u, /الاسم/, '#2');
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    await waitFor(() => expect(posts(server.calls)).toHaveLength(1));
    expect(String(posts(server.calls)[0]?.body)).toContain('1,a\r\n2,b');
  });

  it('accepts an .xlsx file, sends it as raw bytes with no advanced options, and warns balances are not stored here', async () => {
    const sent: { body: unknown; type: string | undefined }[] = [];
    const capture: Handler = (_body, init) => {
      sent.push({
        body: init.body,
        type: (init.headers as Record<string, string>)['content-type'],
      });
      return ok({ ...CLEAN, theoreticalBalances: 3 });
    };
    const server = session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false': capture,
      'POST /items/import?mode=apply&skipInvalid=false': (_body, init) => {
        sent.push({ body: init.body, type: undefined });
        return ok({ ...CLEAN, theoreticalBalances: 3, mode: 'apply' });
      },
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await screen.findByText('ملف CSV أو Excel');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toContain('.xlsx');
    // بايتات ZIP كما في ملف xlsx حقيقي. ZIP bytes as in a real xlsx file.
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    await u.upload(input, new File([bytes], 'items.xlsx'));
    expect(
      await screen.findByText(/الخيارات المتقدمة وتعيين الأعمدة لملفات CSV فقط/),
    ).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'خيارات متقدمة' })).toBeDisabled();
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    expect(await screen.findByText('أرصدة نظرية في الملف')).toBeInTheDocument();
    expect(screen.getByText('أرصدة نظرية في الملف').parentElement).toHaveTextContent('3');
    // الجسم Blob خام بالنوع الصحيح وبالبايتات نفسها، لا نص CSV. The body is a raw Blob with the right type and the same bytes, not CSV text.
    expect(sent[0]?.body).toBeInstanceOf(Blob);
    expect(sent[0]?.type).toContain('spreadsheetml.sheet');
    expect(new Uint8Array(await (sent[0]?.body as Blob).arrayBuffer())).toEqual(bytes);
    await u.click(screen.getByRole('button', { name: 'تطبيق الاستيراد' }));
    await u.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'تطبيق الاستيراد' }),
    );
    expect(await screen.findByText(/لا تُخزَّن الأرصدة هنا/)).toBeInTheDocument();
    expect(screen.getByText(/صفحة أرصدة المهمة واستورد ملف الدورة/)).toBeInTheDocument();
    expect(posts(server.calls).map((c) => c.key)).toEqual([
      'POST /items/import?mode=preview&skipInvalid=false',
      'POST /items/import?mode=apply&skipInvalid=false',
    ]);
  });

  it('a bad Excel file is explained in words', async () => {
    session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false': () => fail(422, 'IMPORT_BAD_XLSX'),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await screen.findByText('ملف CSV أو Excel');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await u.upload(input, new File(['not zip'], 'items.xlsx'));
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذّرت قراءة ملف Excel');
  });

  it('downloads the cycle template as local CSV and server Excel', async () => {
    const created: Blob[] = [];
    const names: string[] = [];
    URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
      created.push(b as Blob);
      return 'blob:x';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const server = session(IMPORT, {
      'GET /items/import/cycle-template?format=xlsx': () => ({
        text: 'PK-binary',
        headers: { 'content-disposition': 'attachment; filename="cycle-template.xlsx"' },
      }),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'قالب الدورة CSV' }));
    expect(names).toEqual(['cycle-template.csv']);
    expect(await created[0]?.text()).toContain('الباركود');
    expect(server.calls.some((c) => c.key.includes('cycle-template'))).toBe(false);
    await u.click(screen.getByRole('button', { name: 'قالب الدورة Excel' }));
    await waitFor(() => expect(names).toEqual(['cycle-template.csv', 'cycle-template.xlsx']));
    expect(server.calls.some((c) => c.key === 'GET /items/import/cycle-template?format=xlsx')).toBe(
      true,
    );
  });
});

describe('import diff summary and hide-absent', () => {
  it('shows new/updated/unchanged/hidden/restored cards and sends hideAbsent', async () => {
    const server = session(IMPORT, {
      'POST /items/import?mode=preview&skipInvalid=false&hideAbsent=true': () =>
        ok({ ...CLEAN, unchanged: 1 }),
    });
    await renderApp('/items/import');
    const u = userEvent.setup();
    await u.click(await screen.findByLabelText(/إخفاء الأصناف الغائبة/));
    await upload(u);
    await u.click(screen.getByRole('button', { name: 'معاينة' }));
    const grid = await screen.findByLabelText('ملخص فروق الاستيراد');
    expect(grid).toHaveTextContent('ستُخفى لغيابها');
    expect(grid).toHaveTextContent('2');
    expect(grid).toHaveTextContent('تعود للظهور');
    expect(posts(server.calls)[0]?.key).toContain('hideAbsent=true');
  });
});
