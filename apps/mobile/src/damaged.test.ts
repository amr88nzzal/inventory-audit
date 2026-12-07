import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { submitDamaged } from './damaged';
import type { DamagedDeps, DamagedInput } from './damaged';

const EID = '0190a000-0000-7000-8000-000000000001';
const PID = '0190a000-0000-7000-8000-000000000002';
const T = '0190a000-0000-7000-8000-0000000000aa';
const photo = { uri: 'file://p.jpg', mime: 'image/jpeg' as const };
const input = (o: Partial<DamagedInput> = {}): DamagedInput => ({
  taskId: T,
  barcode: '629001',
  quantity: '٢',
  photo,
  eventId: EID,
  now: Date.UTC(2026, 11, 7),
  ...o,
});
const mk = (post = vi.fn().mockResolvedValue([{ id: EID, status: 'created' }])) => {
  const upload = vi.fn().mockResolvedValue({ id: PID });
  const deps: DamagedDeps = {
    api: { post, upload } as unknown as DamagedDeps['api'],
    load: vi.fn().mockResolvedValue({ content: 'bytes', size: 10 }),
    uploaded: new Map(),
  };
  return { deps, post, upload };
};

describe('submitDamaged', () => {
  it('uploads the photo then posts the exact damaged event', async () => {
    const { deps, post, upload } = mk();
    expect(await submitDamaged(deps, input({ locationId: PID }))).toBeNull();
    expect(upload).toHaveBeenCalledWith('/files?purpose=damage_photo', 'bytes', 'image/jpeg');
    expect(post).toHaveBeenCalledWith(`/tasks/${T}/scans`, {
      events: [
        {
          id: EID,
          kind: 'damaged',
          barcode: '629001',
          quantity: '2',
          photoFileId: PID,
          scannedAt: '2026-12-07T00:00:00.000Z',
          locationId: PID,
        },
      ],
    });
  });
  it('validates before any network call', async () => {
    const { deps, post, upload } = mk();
    expect(await submitDamaged(deps, input({ photo: null }))).toBe('صورة التلف إلزامية');
    expect(await submitDamaged(deps, input({ quantity: '0' }))).toBe('كمية غير صالحة');
    expect(await submitDamaged(deps, input({ barcode: 'a b' }))).toMatch(/باركود غير صالح/);
    expect(upload).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
  it('rejects a photo over the size limit without uploading', async () => {
    const { deps, upload } = mk();
    deps.load = vi.fn().mockResolvedValue({ content: 'x', size: 5 * 1024 * 1024 + 1 });
    expect(await submitDamaged(deps, input())).toBe('الصورة أكبر من 5 ميغابايت');
    expect(upload).not.toHaveBeenCalled();
  });
  it('a retry after a failed send reuses the uploaded photo', async () => {
    const post = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(null, 'NETWORK', 'x'))
      .mockResolvedValueOnce([{ id: EID, status: 'created' }]);
    const { deps, upload } = mk(post);
    expect(await submitDamaged(deps, input())).toBe('لا اتصال بالخادم، حاول مرة أخرى');
    expect(await submitDamaged(deps, input())).toBeNull();
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it('shows a server rejection in Arabic', async () => {
    const { deps } = mk(
      vi.fn().mockResolvedValue([{ id: EID, status: 'rejected', code: 'INVALID_PHOTO' }]),
    );
    expect(await submitDamaged(deps, input())).toBe('الصورة غير صالحة، التقطها من جديد');
  });
  it('treats a missing result row as an error', async () => {
    const { deps } = mk(vi.fn().mockResolvedValue([]));
    expect(await submitDamaged(deps, input())).toMatch(/تعذّر تسجيل التالف/);
  });
});
