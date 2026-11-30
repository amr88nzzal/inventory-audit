import { createHash } from 'node:crypto';
import { detectImageType, FILE_MAX_BYTES } from '@inventory/shared';
import type { FilePurpose, ImageMime } from '@inventory/shared';
import type { Kysely } from 'kysely';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';

export interface FileDeps {
  db: Kysely<Database>;
}
export interface Actor {
  companyId: string;
  userId: string;
}
export interface FileMeta {
  id: string;
  purpose: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
}

// الرفع: نتحقق من الحجم والنوع الحقيقي هنا (لا نثق بترويسة العميل)، ونحفظ المجزّأ للتحقق لاحقاً.
// Upload: verify size and the real type here (never trust the client header); keep the hash for later checks.
export const uploadFile = async (
  deps: FileDeps,
  actor: Actor,
  bytes: Buffer,
  purpose: FilePurpose,
): Promise<FileMeta> => {
  if (bytes.length === 0) throw new AppError('EMPTY_FILE', 422, 'The file is empty');
  if (bytes.length > FILE_MAX_BYTES)
    throw new AppError('FILE_TOO_LARGE', 413, 'The file is too large');
  const mime = detectImageType(bytes);
  if (!mime)
    throw new AppError('UNSUPPORTED_FILE_TYPE', 415, 'Only JPEG, PNG or WEBP images are allowed');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const id = newId();
  await withTenant(deps.db, actor, async ({ trx }) => {
    await trx
      .insertInto('files')
      .values({
        id,
        company_id: actor.companyId,
        purpose,
        mime,
        size_bytes: bytes.length,
        sha256,
        content: bytes,
        created_by: actor.userId,
      })
      .execute();
  });
  return { id, purpose, mime, sizeBytes: bytes.length, sha256 };
};

export const readFile = async (
  deps: FileDeps,
  actor: Actor,
  id: string,
): Promise<{ mime: ImageMime; content: Buffer; sha256: string }> => {
  const row = await withTenant(deps.db, actor, ({ trx }) =>
    trx
      .selectFrom('files')
      .select(['mime', 'content', 'sha256'])
      .where('id', '=', id)
      .executeTakeFirst(),
  );
  // غير موجود أو لشركة أخرى (RLS تُخفيه): 404 في الحالتين. Missing or another company's (RLS hides it): 404 either way.
  if (!row) throw new AppError('NOT_FOUND', 404, 'File not found');
  return { mime: row.mime as ImageMime, content: row.content, sha256: row.sha256 };
};
