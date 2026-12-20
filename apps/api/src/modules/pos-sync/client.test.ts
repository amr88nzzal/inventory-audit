import { describe, expect, it } from 'vitest';
import { PosClient } from './client';

// عميل عقد نقطة البيع ضد ردود وهمية: ترويسة المفتاح، ترقيم بمؤشر، وأخطاء عربية.
// POS contract client against fake responses: key header, cursor paging, Arabic errors.

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('PosClient', () => {
  it('sends the API key and follows cursors', async () => {
    const seen: { url: string; key: string | null }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), key: new Headers(init?.headers).get('X-Api-Key') });
      const cursor = new URL(String(url)).searchParams.get('cursor');
      return json({
        data: [
          {
            id: cursor ? 'w2' : 'w1',
            code: cursor ? 'B' : 'A',
            nameAr: cursor ? 'ثانٍ' : 'أول',
            nameEn: null,
            branchId: null,
            branchCode: null,
            isDefault: false,
            isActive: true,
            updatedAt: null,
            revision: 1,
            deletedAt: null,
          },
        ],
        meta: { nextCursor: cursor ? null : 'next' },
      });
    }) as typeof fetch;
    const client = new PosClient({
      baseUrl: 'https://pos.example.com/',
      apiKey: 'k-12345678',
      fetchFn,
    });
    const rows = await client.warehouses();
    expect(rows.map((r) => r.id)).toEqual(['w1', 'w2']);
    expect(seen[0]!.url).toContain('/api/v1/integration/warehouses');
    expect(seen.every((s) => s.key === 'k-12345678')).toBe(true);
  });

  it('maps a wrong key and an unreachable POS to Arabic errors', async () => {
    const unauthorized = new PosClient({
      baseUrl: 'https://pos.example.com',
      apiKey: 'wrong-key-1',
      fetchFn: (async () => json({ error: { code: 'UNAUTHORIZED' } }, 401)) as typeof fetch,
    });
    await expect(unauthorized.ping()).rejects.toMatchObject({ code: 'POS_UNAUTHORIZED' });

    const down = new PosClient({
      baseUrl: 'https://pos.example.com',
      apiKey: 'k-12345678',
      fetchFn: (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch,
    });
    await expect(down.ping()).rejects.toMatchObject({ code: 'POS_UNREACHABLE' });
  });

  it('maps rate limiting to its own Arabic error', async () => {
    const client = new PosClient({
      baseUrl: 'https://pos.example.com',
      apiKey: 'k-12345678',
      fetchFn: (async () => json({ error: { code: 'RATE_LIMITED' } }, 429)) as typeof fetch,
    });
    await expect(client.ping()).rejects.toMatchObject({ code: 'POS_RATE_LIMITED' });
  });

  it('rejects a response that breaks the contract', async () => {
    const client = new PosClient({
      baseUrl: 'https://pos.example.com',
      apiKey: 'k-12345678',
      fetchFn: (async () => json({ data: [{ id: 42 }], meta: {} })) as typeof fetch,
    });
    await expect(client.items()).rejects.toMatchObject({ code: 'POS_BAD_RESPONSE' });
  });
});
