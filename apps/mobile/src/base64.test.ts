import { describe, expect, it } from 'vitest';
import { decodeBase64 } from './base64';

const bytes = (s: string): number[] => [...decodeBase64(s)];

describe('decodeBase64', () => {
  it('decodes with 0, 1 and 2 padding characters', () => {
    expect(bytes('TWFu')).toEqual([77, 97, 110]);
    expect(bytes('TWE=')).toEqual([77, 97]);
    expect(bytes('TQ==')).toEqual([77]);
  });
  it('matches Buffer on random bytes, including high bytes (JPEG magic FFD8FF)', () => {
    const src = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x80]);
    expect([...decodeBase64(src.toString('base64'))]).toEqual([...src]);
    const big = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 37) % 256));
    expect(Buffer.from(decodeBase64(big.toString('base64'))).equals(big)).toBe(true);
  });
  it('ignores whitespace and accepts the url-safe alphabet', () => {
    expect(bytes('TW\nFu ')).toEqual([77, 97, 110]);
    expect(bytes(Buffer.from([0xfb, 0xff]).toString('base64url'))).toEqual([0xfb, 0xff]);
  });
  it('returns empty for empty input and rejects invalid characters', () => {
    expect(bytes('')).toEqual([]);
    expect(() => decodeBase64('TW*u')).toThrow('INVALID_BASE64');
  });
});
