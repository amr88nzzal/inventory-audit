import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from './api';
import type { FetchLike, Session } from './api';

const reply = (status: number, body: unknown) => ({ status, json: async () => body });
const setup = (
  handler: (url: string, init: Parameters<FetchLike>[1]) => ReturnType<FetchLike>,
  initial: Session | null = null,
) => {
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  let saved: Session | null = initial;
  const api = createApiClient({
    baseUrl: 'https://x.test',
    fetch: (url, init) => {
      calls.push({ url, init });
      return handler(url, init);
    },
    store: { load: async () => saved, save: async (s) => void (saved = s) },
  });
  return { api, calls, saved: () => saved };
};
const session = (n: number) => ({ data: { accessToken: `a${n}`, refreshToken: `r${n}` } });

describe('api client', () => {
  it('upload sends the raw body with its own content type and the bearer token', async () => {
    const t = setup(async () => reply(200, { data: { id: 'f1' } }), {
      accessToken: 'a1',
      refreshToken: 'r1',
    });
    const body = new Uint8Array([1, 2, 3]);
    expect(await t.api.upload('/files?purpose=product_photo', body, 'image/jpeg')).toEqual({
      id: 'f1',
    });
    const c = t.calls[0]!;
    expect(c.url).toBe('https://x.test/api/v1/files?purpose=product_photo');
    expect(c.init.body).toBe(body);
    expect(c.init.headers['Content-Type']).toBe('image/jpeg');
    expect(c.init.headers['Authorization']).toBe('Bearer a1');
  });

  it('getPage keeps the meta next to the data', async () => {
    const t = setup(async () => reply(200, { data: [1], meta: { summary: { items: 1 } } }), {
      accessToken: 'a1',
      refreshToken: 'r1',
    });
    expect(await t.api.getPage('/x')).toEqual({ data: [1], meta: { summary: { items: 1 } } });
  });

  it('getPage gives an empty meta when the server sends none', async () => {
    const t = setup(async () => reply(200, { data: [] }), {
      accessToken: 'a1',
      refreshToken: 'r1',
    });
    expect(await t.api.getPage('/x')).toEqual({ data: [], meta: {} });
  });

  it('getText returns the raw body and reads it as text, not JSON', async () => {
    const json = vi.fn(async () => {
      throw new Error('not json');
    });
    const t = setup(async () => ({ status: 200, json, text: async () => 'a,b\n1,2' }), {
      accessToken: 'a1',
      refreshToken: 'r1',
    });
    expect(await t.api.getText('/export')).toBe('a,b\n1,2');
    expect(json).not.toHaveBeenCalled();
  });

  it('getText turns an error reply into an ApiError with the server code', async () => {
    const t = setup(async () => reply(403, { error: { code: 'FORBIDDEN', message: 'no' } }), {
      accessToken: 'a1',
      refreshToken: 'r1',
    });
    await expect(t.api.getText('/export')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
  });

  it('getBytes returns the raw bytes with the Accept type and the bearer token', async () => {
    const json = vi.fn(async () => {
      throw new Error('not json');
    });
    const t = setup(
      async () => ({
        status: 200,
        json,
        arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer,
      }),
      { accessToken: 'a1', refreshToken: 'r1' },
    );
    expect(await t.api.getBytes('/tasks/t/reports/pdf', 'application/pdf')).toEqual(
      new Uint8Array([37, 80, 68, 70]),
    );
    expect(json).not.toHaveBeenCalled();
    expect(t.calls[0]!.init.headers['Accept']).toBe('application/pdf');
    expect(t.calls[0]!.init.headers['Authorization']).toBe('Bearer a1');
  });

  it('getBytes turns an error reply (PDF not on the server yet) into an ApiError', async () => {
    const t = setup(async () => reply(404, { error: { code: 'NOT_FOUND', message: 'no' } }), {
      accessToken: 'a1',
      refreshToken: 'r1',
    });
    await expect(t.api.getBytes('/tasks/t/reports/pdf', 'application/pdf')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('getText without a text reader is a bad response, never an empty file', async () => {
    const t = setup(async () => reply(200, {}), { accessToken: 'a1', refreshToken: 'r1' });
    await expect(t.api.getText('/export')).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it('login sends X-Client: mobile and stores both tokens', async () => {
    const t = setup(async () => reply(200, session(1)));
    await t.api.login({ companyCode: 'demo', username: 'u', password: 'p' });
    expect(t.calls[0]!.init.headers['X-Client']).toBe('mobile');
    expect(t.saved()).toEqual({ accessToken: 'a1', refreshToken: 'r1' });
  });

  it('login reports mustChangePassword from the user payload', async () => {
    const mk = (flag: unknown) =>
      setup(async () =>
        reply(200, { data: { ...session(1).data, user: { mustChangePassword: flag } } }),
      );
    expect(await mk(true).api.login({ companyCode: 'c', username: 'u', password: 'p' })).toEqual({
      mustChangePassword: true,
    });
    expect(await mk(false).api.login({ companyCode: 'c', username: 'u', password: 'p' })).toEqual({
      mustChangePassword: false,
    });
    expect(
      await setup(async () => reply(200, session(1))).api.login({
        companyCode: 'c',
        username: 'u',
        password: 'p',
      }),
    ).toEqual({ mustChangePassword: false });
  });

  it('refreshes once on 401, saves the rotated token and replays the request', async () => {
    const t = setup(
      async (url, init) => {
        if (url.endsWith('/auth/refresh')) return reply(200, session(2));
        return init.headers['Authorization'] === 'Bearer a2'
          ? reply(200, { data: { ok: true } })
          : reply(401, {});
      },
      { accessToken: 'a1', refreshToken: 'r1' },
    );
    await expect(t.api.get('/items')).resolves.toEqual({ ok: true });
    expect(t.saved()).toEqual({ accessToken: 'a2', refreshToken: 'r2' });
    expect(t.calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('concurrent 401s share one refresh (the token must not be used twice)', async () => {
    const t = setup(
      async (url, init) => {
        if (url.endsWith('/auth/refresh')) return reply(200, session(2));
        return init.headers['Authorization'] === 'Bearer a2'
          ? reply(200, { data: {} })
          : reply(401, {});
      },
      { accessToken: 'a1', refreshToken: 'r1' },
    );
    await Promise.all([t.api.get('/a'), t.api.get('/b'), t.api.get('/c')]);
    expect(t.calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('a rejected refresh ends the session; a network failure during refresh keeps it', async () => {
    const rejected = setup(
      async (url) => (url.endsWith('/auth/refresh') ? reply(401, {}) : reply(401, {})),
      { accessToken: 'a', refreshToken: 'r' },
    );
    await expect(rejected.api.get('/x')).rejects.toMatchObject({ status: 401 });
    expect(rejected.saved()).toBeNull();

    const offline = setup(
      async (url) => {
        if (url.endsWith('/auth/refresh')) throw new Error('offline');
        return reply(401, {});
      },
      { accessToken: 'a', refreshToken: 'r' },
    );
    await expect(offline.api.get('/x')).rejects.toBeInstanceOf(ApiError);
    expect(offline.saved()).toEqual({ accessToken: 'a', refreshToken: 'r' });
  });

  it('maps a network failure to a retryable ApiError and errors to their code', async () => {
    const down = setup(async () => {
      throw new Error('x');
    });
    const e = await down.api.get('/x').catch((x) => x as ApiError);
    expect(e).toMatchObject({ status: null, code: 'NETWORK', retryable: true });
    const nf = setup(
      async () => reply(404, { error: { code: 'NOT_FOUND', message: 'Item not found' } }),
      { accessToken: 'a', refreshToken: 'r' },
    );
    expect(await nf.api.get('/x').catch((x) => x as ApiError)).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      retryable: false,
    });
  });

  it('logout clears the stored session even if the server is unreachable', async () => {
    const t = setup(
      async () => {
        throw new Error('offline');
      },
      { accessToken: 'a', refreshToken: 'r' },
    );
    await t.api.logout();
    expect(t.saved()).toBeNull();
  });
});
