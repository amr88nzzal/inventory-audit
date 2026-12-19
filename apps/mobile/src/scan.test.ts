import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { lookupFeedback } from './scan';
import type { TaskLookup } from './scan';

const reply = (over: Partial<TaskLookup> = {}): TaskLookup => ({
  found: true,
  item: { name: 'شاي', baseUnit: 'علبة' },
  mine: { entries: 0, baseQuantity: '0' },
  restricted: false,
  ...over,
});

describe('lookupFeedback', () => {
  it('found without a previous count carries only the name', async () => {
    expect(await lookupFeedback(async () => reply())).toEqual({ kind: 'found', name: 'شاي' });
  });

  it('a matched pack unit is named with its factor so a box is not counted as one', async () => {
    expect(
      await lookupFeedback(async () => reply({ matchedUnit: { name: 'صندوق', factor: '24' } })),
    ).toEqual({ kind: 'found', name: 'شاي · صندوق ×24' });
  });

  it('found with a previous count carries it in the base unit', async () => {
    expect(
      await lookupFeedback(async () => reply({ mine: { entries: 2, baseQuantity: '30' } })),
    ).toEqual({ kind: 'found', name: 'شاي', mine: { quantity: '30', unit: 'علبة' } });
  });

  it('an out-of-scope item carries its name; an older server without the flag is just found', async () => {
    expect(await lookupFeedback(async () => reply({ outOfScope: true }))).toEqual({
      kind: 'outOfScope',
      name: 'شاي',
    });
    expect(await lookupFeedback(async () => reply({ outOfScope: false }))).toMatchObject({
      kind: 'found',
    });
  });

  it('restricted wins over out-of-scope, and an unknown barcode is never out-of-scope', async () => {
    expect(await lookupFeedback(async () => reply({ restricted: true, outOfScope: true }))).toEqual(
      { kind: 'restricted' },
    );
    expect(
      await lookupFeedback(async () => reply({ found: false, item: null, outOfScope: true })),
    ).toEqual({ kind: 'unknown' });
  });

  it('an unknown barcode is found:false, an answer rather than an error', async () => {
    expect(await lookupFeedback(async () => reply({ found: false, item: null }))).toEqual({
      kind: 'unknown',
    });
  });

  it('an item under someone else’s recount is restricted even when found', async () => {
    expect(await lookupFeedback(async () => reply({ restricted: true }))).toEqual({
      kind: 'restricted',
    });
  });

  it('network errors, 404 (task not assigned), 5xx and auth failures are no verdict on the barcode', async () => {
    for (const status of [null, 404, 500, 503, 401, 403]) {
      expect(
        await lookupFeedback(async () => {
          throw new ApiError(status, 'X', 'x');
        }),
      ).toEqual({ kind: 'offline' });
    }
    expect(
      await lookupFeedback(async () => {
        throw new Error('boom');
      }),
    ).toEqual({ kind: 'offline' });
  });
});
