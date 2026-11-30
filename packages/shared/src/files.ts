import { z } from 'zod';

// أغراض الصور المسموحة. تُرفق بالملف عند الرفع ويُحدَّد بها من يراها لاحقاً.
// The allowed image purposes. Attached to the file on upload and used to decide later who sees it.
export const FILE_PURPOSES = [
  'item_photo',
  'product_photo',
  'barcode_photo',
  'damage_photo',
] as const;
export type FilePurpose = (typeof FILE_PURPOSES)[number];

export const FILE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageMime = (typeof IMAGE_MIME_TYPES)[number];

export const fileUploadQuerySchema = z.strictObject({ purpose: z.enum(FILE_PURPOSES) });

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0): boolean =>
  b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);

// النوع الحقيقي من بصمة البايتات الأولى لا من ترويسة العميل ولا الامتداد (يمنع رفع ملف خبيث بمسمّى صورة).
// The real type from the leading magic bytes, never from the client header or extension (stops a
// hostile file posing as an image).
export const detectImageType = (bytes: Uint8Array): ImageMime | null => {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  // WEBP: "RIFF" ثم 4 بايتات حجم ثم "WEBP". WEBP: "RIFF", 4 size bytes, then "WEBP".
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8))
    return 'image/webp';
  return null;
};

export const imageExtension = (mime: ImageMime): string =>
  mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp';
