import {
  posBalanceSchema,
  posCategorySchema,
  posItemSchema,
  posPingSchema,
  posSupplierSchema,
  posUnitSchema,
  posWarehouseSchema,
} from '@inventory/shared';
import type {
  PosBalance,
  PosCategory,
  PosItem,
  PosPing,
  PosSupplier,
  PosUnit,
  PosWarehouse,
} from '@inventory/shared';
import { z } from 'zod';
import { AppError } from '../../errors';

// عميل عقد تكامل نقطة البيع (docs/pos-integration-orcastra-ar.md): قراءة فقط
// بمفتاح API، ترقيم بمؤشر، مهلة وحجم ردّ محدودان، وأخطاء عربية واضحة.
// POS integration contract client (docs/pos-integration-orcastra-ar.md): read-only
// with an API key, cursor pagination, bounded timeout/response size, clear errors.

export type PosFetch = typeof fetch;

export interface PosClientDeps {
  baseUrl: string;
  apiKey: string;
  fetchFn?: PosFetch;
  timeoutMs?: number;
}

const MAX_PAGES = 200;
const PAGE_LIMIT = 500;
const MAX_BODY_BYTES = 20 * 1024 * 1024;

const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({
    data: z.array(item),
    meta: z
      .object({
        nextCursor: z.string().nullable().default(null),
        asOf: z.string().nullable().optional(),
      })
      .default({ nextCursor: null }),
  });

export class PosClient {
  private readonly base: string;
  private readonly fetchFn: PosFetch;
  private readonly timeoutMs: number;

  constructor(private readonly deps: PosClientDeps) {
    this.base = deps.baseUrl.replace(/\/+$/, '');
    this.fetchFn = deps.fetchFn ?? fetch;
    this.timeoutMs = deps.timeoutMs ?? 15_000;
  }

  private async get(path: string): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/api/v1/integration${path}`, {
        headers: { 'X-Api-Key': this.deps.apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new AppError(
        'POS_UNREACHABLE',
        502,
        'تعذّر الوصول إلى نقطة البيع؛ تحقق من الرابط والاتصال',
      );
    }
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES)
      throw new AppError('POS_BAD_RESPONSE', 502, 'ردّ نقطة البيع أكبر من الحد المسموح');
    let body: unknown;
    try {
      body = text ? (JSON.parse(text) as unknown) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403)
        throw new AppError(
          'POS_UNAUTHORIZED',
          502,
          'مفتاح نقطة البيع مرفوض؛ تحقق من المفتاح وصلاحيته',
        );
      if (res.status === 429)
        throw new AppError(
          'POS_RATE_LIMITED',
          502,
          'نقطة البيع حدّت معدل الطلبات؛ أعد المحاولة لاحقاً',
        );
      if (res.status === 404)
        throw new AppError(
          'POS_NOT_FOUND',
          502,
          'نقطة التكامل غير موجودة في نقطة البيع؛ تأكد من تجهيزها حسب المواصفة',
        );
      throw new AppError('POS_ERROR', 502, `خطأ من نقطة البيع (HTTP ${res.status})`);
    }
    return body;
  }

  private parse<T>(schema: z.ZodType<T>, body: unknown): T {
    const r = schema.safeParse(body);
    if (!r.success)
      throw new AppError('POS_BAD_RESPONSE', 502, 'ردّ نقطة البيع لا يطابق عقد التكامل المتفق عليه');
    return r.data;
  }

  async ping(): Promise<PosPing> {
    const body = await this.get('/ping');
    const envelope = this.parse(z.object({ data: posPingSchema }), body);
    return envelope.data;
  }

  private async listAll<T>(
    path: string,
    item: z.ZodType<T>,
    extra: Record<string, string> = {},
  ): Promise<{ rows: T[]; asOf: string | null }> {
    const rows: T[] = [];
    let cursor: string | null = null;
    let asOf: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({ limit: String(PAGE_LIMIT), ...extra });
      if (cursor) q.set('cursor', cursor);
      const parsed = this.parse(pageSchema(item), await this.get(`${path}?${q.toString()}`));
      rows.push(...parsed.data);
      asOf = parsed.meta.asOf ?? asOf;
      cursor = parsed.meta.nextCursor;
      if (!cursor) return { rows, asOf };
    }
    throw new AppError('POS_BAD_RESPONSE', 502, 'صفحات نقطة البيع لا تنتهي؛ أوقفنا الجلب حمايةً');
  }

  warehouses = (): Promise<PosWarehouse[]> =>
    this.listAll('/warehouses', posWarehouseSchema).then((r) => r.rows);
  units = (): Promise<PosUnit[]> => this.listAll('/units', posUnitSchema).then((r) => r.rows);
  categories = (): Promise<PosCategory[]> =>
    this.listAll('/categories', posCategorySchema).then((r) => r.rows);
  suppliers = (): Promise<PosSupplier[]> =>
    this.listAll('/suppliers', posSupplierSchema).then((r) => r.rows);
  items = (): Promise<PosItem[]> => this.listAll('/items', posItemSchema).then((r) => r.rows);
  balances = (warehouseExternalId: string): Promise<{ rows: PosBalance[]; asOf: string | null }> =>
    this.listAll('/balances', posBalanceSchema, { warehouseId: warehouseExternalId });
}
