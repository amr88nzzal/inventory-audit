import { randomUUID } from 'node:crypto';
import { DEMO_COMPANY_CODE, DEMO_ITEMS, DEMO_PASSWORD, DEMO_WORKFLOW } from '@inventory/shared';

// بيانات سير العمل للشركة التجريبية: مهام بكل حالاتها ومسح وإبطال وإعادة عدّ وإغلاق ومواد غير معرّفة وصور وباركودات بديلة.
// تُنشأ عبر واجهة API الحقيقية بحسابات الشركة التجريبية، فتمرّ على كل قواعد العمل (النطاق والصلاحيات والتجميد) ولا تُدخَل أرقام بالقوة.
// آمنة للإعادة: كل عنصر يُتجاوز إن وُجد (المهام بعنوانها، والمواد غير المعرّفة بباركودها، والباركود البديل).
// Demo workflow data: tasks in every state, scans, voids, recounts, closing, unknown items, photos and alias barcodes.
// Created through the real API as the demo accounts, so every business rule applies (scope, permissions, freezing) and no
// number is forced in. Repeat-safe: every item is skipped when it exists (tasks by title, pending items by barcode, the alias).

// صورة PNG صالحة بحجم بكسل واحد (للتجربة فقط). A valid 1x1 PNG (for the demo only).
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

interface Opts {
  body?: unknown;
  raw?: { content: Buffer | string; type: string };
  headers?: Record<string, string>;
}
interface Reply {
  status: number;
  data: unknown;
  code: string | undefined;
}

const make = (baseUrl: string) => {
  const call = async (
    token: string | null,
    method: string,
    path: string,
    opts: Opts = {},
  ): Promise<Reply> => {
    const headers: Record<string, string> = { ...opts.headers };
    if (token) headers['authorization'] = `Bearer ${token}`;
    let body: RequestInit['body'] | undefined;
    if (opts.raw) {
      headers['content-type'] = opts.raw.type;
      body = opts.raw.content as unknown as RequestInit['body'];
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers,
      ...(body ? { body } : {}),
    });
    const json = (await res.json().catch(() => ({}))) as {
      data?: unknown;
      error?: { code?: string };
    };
    return { status: res.status, data: json.data, code: json.error?.code };
  };
  // يفشل بوضوح إن لم تكن الحالة المتوقعة. Fails loudly unless the status is the expected one.
  const must = async (
    token: string | null,
    method: string,
    path: string,
    opts: Opts = {},
    ok: readonly number[] = [200, 201],
  ): Promise<unknown> => {
    const r = await call(token, method, path, opts);
    if (!ok.includes(r.status))
      throw new Error(`${method} ${path} -> ${r.status} ${r.code ?? ''}`.trim());
    return r.data;
  };
  return { call, must };
};

export interface WorkflowSummary {
  tasks: string[];
  pending: string[];
  skipped: string[];
}

export const seedDemoWorkflow = async (baseUrl: string): Promise<WorkflowSummary> => {
  const { must } = make(baseUrl);
  const out: WorkflowSummary = { tasks: [], pending: [], skipped: [] };

  const session = async (username: string): Promise<{ token: string; id: string }> => {
    const d = (await must(null, 'POST', '/auth/login', {
      body: { companyCode: DEMO_COMPANY_CODE, username, password: DEMO_PASSWORD },
    })) as { accessToken: string; user: { id: string } };
    return { token: d.accessToken, id: d.user.id };
  };
  const admin = await session('demo.admin');
  const sup = await session('demo.supervisor');
  const a1 = await session('demo.auditor1');
  const a2 = await session('demo.auditor2');
  const a3 = await session('demo.auditor3');

  const items = (await must(admin.token, 'GET', '/items?pageSize=100&includeHidden=true')) as {
    id: string;
    barcode: string;
  }[];
  const itemId = new Map(items.map((i) => [i.barcode, i.id]));
  const it = (n: number): string => DEMO_ITEMS[n]!.barcode;
  const idOf = (n: number): string => {
    const id = itemId.get(it(n));
    if (!id) throw new Error(`Demo item ${n} is missing; run seed-demo first`);
    return id;
  };

  const warehouses = (await must(admin.token, 'GET', '/warehouses?pageSize=100')) as {
    id: string;
    code: string;
  }[];
  const wh = (code: string): string => {
    const w = warehouses.find((x) => x.code === code);
    if (!w) throw new Error(`Demo warehouse ${code} is missing`);
    return w.id;
  };
  const locs = async (code: string): Promise<Map<string, string>> =>
    new Map(
      (
        (await must(admin.token, 'GET', `/warehouses/${wh(code)}/locations`)) as {
          id: string;
          code: string;
        }[]
      ).map((l) => [l.code, l.id]),
    );
  const main = await locs('MAIN');
  const br1 = await locs('BR1');
  const loc = (m: Map<string, string>, code: string): string => m.get(code)!;

  // باركود بديل مباشر للصنف الأول (409 = موجود سابقاً). A direct alias on the first item (409 = already there).
  const aliasReply = await make(baseUrl).call(admin.token, 'POST', `/items/${idOf(0)}/barcodes`, {
    body: { barcode: DEMO_WORKFLOW.alias },
  });
  if (aliasReply.status !== 201 && aliasReply.status !== 409 && aliasReply.status !== 200)
    throw new Error(`alias -> ${aliasReply.status} ${aliasReply.code ?? ''}`);

  // ----- المواد غير المعرّفة -----
  const existingPending = new Set(
    ((await must(admin.token, 'GET', '/pending-items?pageSize=100')) as { barcode: string }[]).map(
      (p) => p.barcode,
    ),
  );
  const photo = async (token: string, purpose: string): Promise<string> =>
    (
      (await must(token, 'POST', `/files?purpose=${purpose}`, {
        raw: { content: PNG_1X1, type: 'image/png' },
      })) as { id: string }
    ).id;
  const registerPending = async (
    who: { token: string },
    spec: { barcode: string; name: string; price?: string },
    withPhotos: boolean,
  ): Promise<{ id: string; version: number } | null> => {
    if (existingPending.has(spec.barcode)) {
      out.skipped.push(`pending:${spec.barcode}`);
      return null;
    }
    const photos = withPhotos
      ? {
          productPhotoId: await photo(who.token, 'product_photo'),
          barcodePhotoId: await photo(who.token, 'barcode_photo'),
        }
      : {};
    const created = (await must(who.token, 'POST', '/pending-items', {
      body: { ...spec, ...photos },
    })) as { id: string; version: number };
    out.pending.push(spec.barcode);
    return created;
  };
  const P = DEMO_WORKFLOW.pending;
  await registerPending(a1, P.waiting, true);
  const toApprove = await registerPending(a1, P.approve, true);
  if (toApprove)
    await must(admin.token, 'POST', `/pending-items/${toApprove.id}/approve`, {
      body: { version: toApprove.version, category: 'مشروبات', supplier: 'مصنع الواحة' },
    });
  const toReject = await registerPending(a1, P.reject, false);
  if (toReject)
    await must(admin.token, 'POST', `/pending-items/${toReject.id}/reject`, {
      body: { version: toReject.version, reason: 'الصورة غير واضحة، أعد تسجيله بملصق مقروء' },
    });
  const toLink = await registerPending(a1, P.link, true);
  if (toLink)
    await must(admin.token, 'POST', `/pending-items/${toLink.id}/link`, {
      body: { version: toLink.version, itemId: idOf(0) },
    });
  await registerPending(a2, P.branch, false);

  // ----- المهام -----
  const existingTasks = new Set(
    ((await must(admin.token, 'GET', '/tasks?pageSize=100')) as { title: string }[]).map(
      (t) => t.title,
    ),
  );
  const T = DEMO_WORKFLOW.titles;
  const createTask = async (
    title: string,
    body: Record<string, unknown>,
  ): Promise<string | null> => {
    if (existingTasks.has(title)) {
      out.skipped.push(`task:${title}`);
      return null;
    }
    const t = (await must(sup.token, 'POST', '/tasks', { body: { title, ...body } })) as {
      id: string;
    };
    out.tasks.push(title);
    return t.id;
  };
  const version = async (id: string): Promise<number> =>
    ((await must(sup.token, 'GET', `/tasks/${id}`)) as { version: number }).version;
  const balances = (id: string, rows: [number, string][]): Promise<unknown> =>
    must(sup.token, 'POST', `/tasks/${id}/balances?mode=apply`, {
      raw: {
        content: `barcode,quantity\r\n${rows.map(([n, q]) => `${it(n)},${q}`).join('\r\n')}\r\n`,
        type: 'text/csv',
      },
    });
  const start = async (id: string): Promise<void> => {
    await must(sup.token, 'POST', `/tasks/${id}/start`, { body: { version: await version(id) } });
  };
  const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
  const count = (
    barcode: string,
    quantity: string,
    minutesAgo: number,
    locationId?: string,
  ): Record<string, unknown> => ({
    id: randomUUID(),
    kind: 'count',
    barcode,
    quantity,
    scannedAt: ago(minutesAgo),
    ...(locationId ? { locationId } : {}),
  });
  const scan = (token: string, taskId: string, events: Record<string, unknown>[]) =>
    must(token, 'POST', `/tasks/${taskId}/scans`, { body: { events } });

  // 1) جرد قيد التنفيذ: مطابق ونقص وزيادة وضمن التفاوت وكسور وإبطال ولم يُعدّ ومجهول وباركود بديل وإعادة عدّ.
  const running = await createTask(T.running, {
    warehouseId: wh('MAIN'),
    assigneeIds: [a1.id, a3.id],
    tolerancePct: '1',
    notes: 'مهمة تجريبية تغطي كل أنواع النتائج',
  });
  if (running) {
    await balances(running, [
      [0, '120'],
      [1, '36'],
      [2, '48'],
      [3, '200'],
      [4, '15.5'],
      [5, '80'],
      [6, '40'],
    ]);
    await start(running);
    const mistaken = count(it(5), '800', 50, loc(main, 'B-01'));
    await scan(a1.token, running, [
      count(DEMO_WORKFLOW.alias, '60', 90, loc(main, 'A-01')), // بالباركود البديل. Through the alias.
      count(it(0), '60', 85, loc(main, 'A-02')),
      count(it(1), '20', 80, loc(main, 'A-01')),
      count(it(1), '10', 75, loc(main, 'A-02')),
      count(it(2), '52', 70, loc(main, 'B-01')),
      count(it(3), '201', 65),
      count(it(4), '10.25', 60),
      count(it(4), '5.25', 58),
      mistaken,
      count(DEMO_WORKFLOW.unknownCounted, '3', 40),
    ]);
    // إبطال العدّة الخاطئة (800) ثم العدّ الصحيح. Void the mistaken count (800), then the right one.
    await scan(a1.token, running, [
      {
        id: randomUUID(),
        kind: 'void',
        voidsId: (mistaken as { id: string }).id,
        scannedAt: ago(45),
      },
      count(it(5), '80', 44, loc(main, 'B-01')),
    ]);
    // إعادة عدّ للمعلَّم لمراجع ثانٍ، ويعدّ هو صنفاً واحداً. Recount of the flagged items for a second reviewer, who counts one item.
    await must(sup.token, 'POST', `/tasks/${running}/recounts`, {
      body: {
        flagged: true,
        tolerancePct: '1',
        assigneeId: a3.id,
        reason: 'فروقات تتجاوز التفاوت، يرجى إعادة العدّ',
      },
    });
    await scan(a3.token, running, [count(it(1), '36', 10, loc(main, 'A-01'))]);
  }

  // 2) جرد مغلق: نتائج مجمَّدة بعد اعتماد المعلَّم. A closed task: frozen results after acknowledging the flagged items.
  const closed = await createTask(T.closed, {
    warehouseId: wh('MAIN'),
    assigneeIds: [a1.id],
    tolerancePct: '0.5',
  });
  if (closed) {
    await balances(closed, [
      [0, '100'],
      [1, '30'],
      [2, '40'],
      [3, '75'],
      [4, '12'],
    ]);
    await start(closed);
    await scan(a1.token, closed, [
      count(it(0), '100', 300, loc(main, 'A-01')),
      count(it(1), '27', 290, loc(main, 'A-02')),
      count(it(2), '44', 280, loc(main, 'B-01')),
      count(it(3), '75', 270, loc(main, 'B-02')),
    ]);
    await must(sup.token, 'POST', `/tasks/${closed}/close`, {
      body: {
        version: await version(closed),
        acknowledgeFlagged: true,
        note: 'أُغلق بعد مراجعة الفروقات (تجريبي)',
      },
      headers: { 'Idempotency-Key': `demo-close-${closed}` },
    });
  }

  // 3) ملغاة. Cancelled.
  const cancelled = await createTask(T.cancelled, {
    warehouseId: wh('MAIN'),
    assigneeIds: [a1.id],
    notes: 'أُلغيت قبل البدء',
  });
  if (cancelled)
    await must(sup.token, 'POST', `/tasks/${cancelled}/cancel`, {
      body: { version: await version(cancelled) },
    });

  // 4) عدّ أعمى لفرع عمّان قيد التنفيذ. A blind count for the Amman branch, running.
  const blind = await createTask(T.blind, {
    warehouseId: wh('BR1'),
    assigneeIds: [a2.id],
    blindCount: true,
    tolerancePct: '5',
  });
  if (blind) {
    await balances(blind, [
      [0, '24'],
      [1, '48'],
      [2, '18'],
    ]);
    await start(blind);
    await scan(a2.token, blind, [
      count(it(0), '12', 30, loc(br1, 'R-01')),
      count(it(0), '12', 25, loc(br1, 'R-02')),
      count(it(1), '40', 20, loc(br1, 'R-01')),
    ]);
  }

  // 5) نطاق وتعبئة وتالف وصفر حقيقي ومخفي من الاستيراد ومجهول بسياقه.
  // Scope, pack units, damaged, a true zero, an import-hidden item and a contextual unknown.
  const scoped = await createTask(T.scopedPack, {
    warehouseId: wh('MAIN'),
    assigneeIds: [a1.id],
    tolerancePct: '0',
    scopeLocationIds: [loc(main, 'A-01')],
    scopeItemIds: [idOf(1), idOf(13), idOf(14)],
    notes: 'مثال التعبئة: 2×24 + 3×12 + 5 = 89، والتالف خارج المعدود',
  });
  if (scoped) {
    await balances(scoped, [
      [1, '89'],
      [13, '7'],
      [14, '0'],
    ]);
    await start(scoped);
    const damagePhoto = await photo(a1.token, 'damage_photo');
    await scan(a1.token, scoped, [
      count(DEMO_WORKFLOW.packExample.pack24, '2', 35, loc(main, 'A-01')),
      count(DEMO_WORKFLOW.packExample.pack12, '3', 34, loc(main, 'A-01')),
      count(DEMO_WORKFLOW.packExample.base, '5', 33, loc(main, 'A-01')),
      count(it(13), '7', 32, loc(main, 'A-01')),
      {
        id: randomUUID(),
        kind: 'damaged',
        barcode: DEMO_WORKFLOW.packExample.pack12,
        quantity: '1',
        photoFileId: damagePhoto,
        scannedAt: ago(31),
        locationId: loc(main, 'A-01'),
      },
      count(DEMO_WORKFLOW.scopedUnknown, '4', 30, loc(main, 'A-01')),
    ]);
    // محاولتان خارج النطاق تثبتان الرفض ولا تُحفظان قراءتين.
    // Two out-of-scope attempts prove rejection and are not stored as readings.
    const rejected = (await scan(a1.token, scoped, [
      count(it(0), '1', 29, loc(main, 'A-01')),
      count(it(1), '1', 28, loc(main, 'B-01')),
    ])) as { status: string; code?: string }[];
    if (rejected[0]?.code !== 'ITEM_OUT_OF_SCOPE' || rejected[1]?.code !== 'LOCATION_OUT_OF_SCOPE')
      throw new Error(`demo scope rejection mismatch: ${JSON.stringify(rejected)}`);
  }

  // 6) مسودة بموعد بدء لاحق. A draft with a later start time.
  await createTask(T.branchDraft, {
    warehouseId: wh('BR1'),
    assigneeIds: [a2.id],
    startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    notes: 'مسودة لم تبدأ بعد',
  });

  return out;
};
