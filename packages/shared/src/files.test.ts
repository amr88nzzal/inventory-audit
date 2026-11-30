import { describe, expect, it } from 'vitest';
import { detectImageType, FILE_PURPOSES, fileUploadQuerySchema, imageExtension } from './files';

const bytes = (...v: number[]) => Uint8Array.from(v);
const webp = (tag = 'WEBP') =>
  Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, ...[...tag].map((c) => c.charCodeAt(0)), 0]);

describe('detectImageType', () => {
  it('recognises JPEG, PNG and WEBP by magic bytes', () => {
    expect(detectImageType(bytes(0xff, 0xd8, 0xff, 0xe0, 0))).toBe('image/jpeg');
    expect(detectImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe(
      'image/png',
    );
    expect(detectImageType(webp())).toBe('image/webp');
  });

  it('rejects RIFF files that are not WEBP (e.g. WAV)', () => {
    expect(detectImageType(webp('WAVE'))).toBeNull();
  });

  it('rejects text, HTML, SVG, GIF, empty and truncated input', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(detectImageType(enc('<html><script>alert(1)</script>'))).toBeNull();
    expect(detectImageType(enc('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectImageType(enc('GIF89a'))).toBeNull();
    expect(detectImageType(new Uint8Array())).toBeNull();
    expect(detectImageType(bytes(0xff, 0xd8))).toBeNull();
    expect(detectImageType(bytes(0x89, 0x50, 0x4e, 0x47))).toBeNull();
    expect(detectImageType(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45))).toBeNull();
  });
});

describe('fileUploadQuerySchema / imageExtension', () => {
  it('accepts only known purposes and no extra keys', () => {
    expect(fileUploadQuerySchema.safeParse({ purpose: 'damage_photo' }).success).toBe(true);
    expect(fileUploadQuerySchema.safeParse({ purpose: 'avatar' }).success).toBe(false);
    expect(fileUploadQuerySchema.safeParse({}).success).toBe(false);
    expect(fileUploadQuerySchema.safeParse({ purpose: 'item_photo', x: 1 }).success).toBe(false);
  });
  it('lists exactly the four purposes the database CHECK allows', () => {
    expect([...FILE_PURPOSES]).toEqual([
      'item_photo',
      'product_photo',
      'barcode_photo',
      'damage_photo',
    ]);
  });
  it('maps mime to a safe extension', () => {
    expect(imageExtension('image/jpeg')).toBe('jpg');
    expect(imageExtension('image/png')).toBe('png');
    expect(imageExtension('image/webp')).toBe('webp');
  });
});
