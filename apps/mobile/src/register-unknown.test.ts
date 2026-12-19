import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { registerErrorMessage, submitUnknownItem } from './register-unknown';
import type { Photo, RegisterDeps, RegisterInput } from './register-unknown';

const P1: Photo = { uri: 'file:///a.jpg', mime: 'image/jpeg' };
const P2: Photo = { uri: 'file:///b.png', mime: 'image/png' };
const input = (over: Partial<RegisterInput> = {}): RegisterInput => ({
  barcode: '6290099',
  name: 'مادة',
  price: '',
  note: '',
  product: null,
  barcodePhoto: null,
  ...over,
});
const setup = (opts: { post?: () => Promise<unknown>; size?: number } = {}) => {
  const uploads: { path: string; type: string }[] = [];
  const posts: { path: string; body: unknown }[] = [];
  let n = 0;
  const deps: RegisterDeps = {
    api: {
      upload: (async (path: string, _c: unknown, type: string) => {
        uploads.push({ path, type });
        return { id: `id-${++n}` };
      }) as RegisterDeps['api']['upload'],
      post: (async (path: string, body: unknown) => {
        posts.push({ path, body });
        return opts.post ? opts.post() : {};
      }) as RegisterDeps['api']['post'],
    },
    load: async () => ({ content: 'bytes', size: opts.size ?? 10 }),
    uploaded: new Map(),
  };
  return { deps, uploads, posts };
};

describe('submitUnknownItem', () => {
  it('uploads each photo with its purpose and type, then posts their ids', async () => {
    const { deps, uploads, posts } = setup();
    const r = await submitUnknownItem(
      deps,
      input({ price: ' 4.5 ', note: ' ملاحظة ', product: P1, barcodePhoto: P2 }),
    );
    expect(r).toBeNull();
    expect(uploads).toEqual([
      { path: '/files?purpose=product_photo', type: 'image/jpeg' },
      { path: '/files?purpose=barcode_photo', type: 'image/png' },
    ]);
    expect(posts).toEqual([
      {
        path: '/pending-items',
        body: {
          barcode: '6290099',
          name: 'مادة',
          price: '4.5',
          note: 'ملاحظة',
          productPhotoId: 'id-1',
          barcodePhotoId: 'id-2',
        },
      },
    ]);
  });

  it('photos, price and note are optional', async () => {
    const { deps, uploads, posts } = setup();
    expect(await submitUnknownItem(deps, input())).toBeNull();
    expect(uploads).toHaveLength(0);
    expect(posts[0]!.body).toEqual({ barcode: '6290099', name: 'مادة' });
  });

  it('rejects an empty name or a bad price locally, sending nothing', async () => {
    const { deps, uploads, posts } = setup();
    expect(await submitUnknownItem(deps, input({ name: '  ' }))).toMatch(/الاسم/);
    expect(await submitUnknownItem(deps, input({ price: '-1', product: P1 }))).toMatch(/السعر/);
    expect(uploads).toHaveLength(0);
    expect(posts).toHaveLength(0);
  });

  it('a retry after a failed create does not upload the photo again', async () => {
    let calls = 0;
    const { deps, uploads, posts } = setup({
      post: async () => {
        if (++calls === 1) throw new ApiError(500, 'INTERNAL', 'x');
        return {};
      },
    });
    const i = input({ product: P1 });
    expect(await submitUnknownItem(deps, i)).toMatch(/تعذّر/);
    expect(await submitUnknownItem(deps, i)).toBeNull();
    expect(uploads).toHaveLength(1);
    expect((posts[1]!.body as { productPhotoId: string }).productPhotoId).toBe('id-1');
  });

  it('refuses a photo over 5 MB before uploading it', async () => {
    const { deps, uploads } = setup({ size: 5 * 1024 * 1024 + 1 });
    expect(await submitUnknownItem(deps, input({ product: P1 }))).toMatch(/5 ميغابايت/);
    expect(uploads).toHaveLength(0);
  });

  it('maps server codes to Arabic messages', () => {
    const e = (code: string) => registerErrorMessage(new ApiError(409, code, 'm'));
    expect(e('PENDING_EXISTS')).toMatch(/ينتظر المراجعة/);
    expect(e('ITEM_EXISTS')).toMatch(/صنف معرّف/);
    expect(e('FORBIDDEN')).toMatch(/صلاحية/);
    expect(e('NETWORK')).toMatch(/اتصال/);
    expect(e('WHATEVER')).toBe('تعذّر إرسال المادة (WHATEVER 409: m)');
    expect(registerErrorMessage(new Error('x'))).toBe('تعذّر إرسال المادة (x)');
    expect(registerErrorMessage('str')).toBe('تعذّر إرسال المادة');
  });
});

describe('register context (phase 5)', () => {
  it('passes task/location/quantity context through to the pending create', async () => {
    const { deps, posts } = setup();
    const taskId = '00000000-0000-7000-8000-0000000000aa';
    const locationId = '00000000-0000-7000-8000-0000000000bb';
    const r = await submitUnknownItem(
      deps,
      input({ taskId, locationId, quantity: '2', unitName: 'صندوق', supplier: 'مورد' }),
    );
    expect(r).toBeNull();
    expect(posts[0]!.body).toEqual({
      barcode: '6290099',
      name: 'مادة',
      quantity: '2',
      unitName: 'صندوق',
      taskId,
      locationId,
      supplier: 'مورد',
    });
  });
});
