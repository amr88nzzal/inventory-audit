import { describe, expect, it } from 'vitest';
import { makeUuid, randomV4 } from './uuid';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const GOOD = '11111111-2222-4333-8444-555555555555';

describe('uuid', () => {
  it('randomV4 yields valid v4 ids that differ', () => {
    const a = randomV4();
    expect(a).toMatch(V4);
    expect(randomV4()).not.toBe(a);
  });

  it('randomV4 sets version and variant even for the extreme random values', () => {
    expect(randomV4(() => 0)).toMatch(V4);
    expect(randomV4(() => 0.999999)).toMatch(V4);
  });

  it('uses the native source when it works', () => {
    expect(makeUuid({ native: () => GOOD })()).toBe(GOOD);
  });

  it('falls back when the native module throws, and never retries it', () => {
    let calls = 0;
    const id = makeUuid({
      native: () => {
        calls++;
        throw new Error("Cannot find native module 'ExpoCrypto'");
      },
      web: () => GOOD,
    });
    expect(id()).toBe(GOOD);
    expect(id()).toBe(GOOD);
    expect(calls).toBe(1);
  });

  it('ignores a source that returns something that is not a UUID', () => {
    expect(makeUuid({ native: () => 'nope', web: () => GOOD })()).toBe(GOOD);
  });

  it('with no working source it still returns a valid v4', () => {
    const id = makeUuid({
      native: () => {
        throw new Error('x');
      },
    })();
    expect(id).toMatch(V4);
  });
});
