import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { buildScanOp, NOTE_MAX, parseNote, parseQuantity, sendScanOp } from './scan-events';

const op = buildScanOp({
  id: '00000000-0000-4000-8000-000000000001',
  taskId: 'T',
  barcode: '123',
  quantity: '2',
  now: Date.UTC(2026, 10, 27, 7, 0, 0),
});
const queued = { ...op, createdAt: 0, attempts: 0, nextAttemptAt: 0, status: 'pending' as const };

describe('parseQuantity', () => {
  it('accepts positive decimals, Arabic digits and commas', () => {
    expect(parseQuantity('3')).toBe('3');
    expect(parseQuantity(' ٢٫٥ ')).toBe('2.5');
    expect(parseQuantity('1,25')).toBe('1.25');
  });
  it('AC-05: accepts expressions in Western, Arabic and Persian digits', () => {
    expect(parseQuantity('6*24')).toBe('144');
    expect(parseQuantity('٦*٢٤')).toBe('144');
    expect(parseQuantity('۶*۲۴')).toBe('144');
    expect(parseQuantity('6✕24')).toBe('144');
    expect(parseQuantity('48／2')).toBe('24');
    expect(parseQuantity('.5*2')).toBe('1');
    expect(parseQuantity('4*24+6*12')).toBe('168');
  });
  // تغيّر مقصود: كان الحد 3 منازل ويرفض ما زاد؛ الآن حتى 6 منازل مثل مخطط الخادم وما زاد يُقرَّب.
  // Intentional change: the cap was 3 decimals, rejecting more; now 6 like the server schema,
  // and extra places are rounded.
  it('accepts up to 6 decimals (server schema), rounding beyond', () => {
    expect(parseQuantity('1.2345')).toBe('1.2345');
    expect(parseQuantity('1.234567')).toBe('1.234567');
    expect(parseQuantity('1.2345678')).toBe('1.234568');
    expect(parseQuantity('1/3')).toBe('0.333333');
    expect(parseQuantity('99999999999999')).toBe('99999999999999');
    expect(parseQuantity('999999999999999')).toBeNull();
  });
  it('rejects zero, negatives, malformed expressions and junk', () => {
    for (const t of ['', '0', '0.0', '-1', '6*', 'abc', '1e3', '1.', '6 24', '5-5', '4/0'])
      expect(parseQuantity(t), t).toBeNull();
  });
});

describe('buildScanOp', () => {
  it('uses the given id and an ISO time, omitting empty optionals', () => {
    expect(op.id).toBe('00000000-0000-4000-8000-000000000001');
    expect(op.payload).toEqual({
      taskId: 'T',
      barcode: '123',
      quantity: '2',
      scannedAt: '2026-11-27T07:00:00.000Z',
    });
  });
});

describe('sendScanOp', () => {
  const api = (status: string, code?: string) => ({
    post: async <T>(path: string, body: unknown): Promise<T> => {
      expect(path).toBe('/tasks/T/scans');
      const ev = (body as { events: { id: string; kind: string }[] }).events[0]!;
      expect(ev.kind).toBe('count');
      return [{ id: ev.id, status, ...(code ? { code } : {}) }] as T;
    },
  });
  it('treats created and duplicate as done', async () => {
    await expect(sendScanOp(api('created'), queued)).resolves.toBeUndefined();
    await expect(sendScanOp(api('duplicate'), queued)).resolves.toBeUndefined();
  });
  it('turns a rejection into a non-retryable 422 error', async () => {
    const err = await sendScanOp(api('rejected', 'INVALID_UNIT'), queued).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, code: 'INVALID_UNIT', retryable: false });
  });
  it('fails when the server omits the event result', async () => {
    const empty = { post: async <T>(): Promise<T> => [] as T };
    await expect(sendScanOp(empty, queued)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });
});

describe('parseNote', () => {
  it('blank means no note, otherwise trims', () => {
    expect(parseNote('')).toBeUndefined();
    expect(parseNote('   ')).toBeUndefined();
    expect(parseNote('  علبة مفتوحة ')).toBe('علبة مفتوحة');
  });
  it('allows exactly the max length and rejects one more', () => {
    expect(parseNote('x'.repeat(NOTE_MAX))).toBe('x'.repeat(NOTE_MAX));
    expect(parseNote('x'.repeat(NOTE_MAX + 1))).toBeNull();
  });
});

describe('note on the scan op', () => {
  it('is carried into the payload and the sent event, and omitted when absent', async () => {
    const withNote = buildScanOp({
      id: '00000000-0000-4000-8000-000000000002',
      taskId: 'T',
      barcode: '123',
      quantity: '2',
      now: 0,
      note: 'تالف جزئياً',
    });
    expect(withNote.payload.note).toBe('تالف جزئياً');
    expect('note' in op.payload).toBe(false);
    const post = vi.fn().mockResolvedValue([{ id: withNote.id, status: 'created' }]);
    await sendScanOp({ post }, { ...queued, ...withNote });
    expect(
      (post.mock.calls[0]![1] as { events: Record<string, unknown>[] }).events[0]!['note'],
    ).toBe('تالف جزئياً');
    const post2 = vi.fn().mockResolvedValue([{ id: op.id, status: 'created' }]);
    await sendScanOp({ post: post2 }, queued);
    expect(
      'note' in (post2.mock.calls[0]![1] as { events: Record<string, unknown>[] }).events[0]!,
    ).toBe(false);
  });
});
