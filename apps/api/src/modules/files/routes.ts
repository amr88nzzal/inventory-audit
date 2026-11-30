import { fileUploadQuerySchema, FILE_MAX_BYTES, imageExtension } from '@inventory/shared';
import { Router, raw } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { RequirePermission } from '../rbac';
import { readFile, uploadFile } from './service';
import type { Actor, FileDeps } from './service';

const uuidSchema = z.uuid();
const actorOf = (req: Request): Actor => {
  const auth = req.auth;
  if (!auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
  return { companyId: auth.companyId, userId: auth.userId };
};

export const createFileRouter = (deps: FileDeps, requirePermission: RequirePermission): Router => {
  const router = Router();

  // الجسم بايتات خام؛ المحلل خاص بالمسار كي لا يتأثر حد JSON العام. نقبل أي Content-Type ونفحص البايتات فعلياً.
  // The body is raw bytes; the parser is route-level so the global JSON limit is untouched. Any
  // Content-Type is accepted and the bytes themselves are what get checked.
  router.post(
    '/files',
    requirePermission('inventory.file.upload'),
    raw({ type: () => true, limit: FILE_MAX_BYTES }),
    async (req, res) => {
      const { purpose } = parseInput(fileUploadQuerySchema, req.query);
      const body: unknown = req.body;
      if (!Buffer.isBuffer(body)) throw new AppError('EMPTY_FILE', 422, 'The file is empty');
      res.status(201).json({ data: await uploadFile(deps, actorOf(req), body, purpose), meta: {} });
    },
  );

  router.get('/files/:id', requirePermission('inventory.file.read'), async (req, res) => {
    const parsed = uuidSchema.safeParse(req.params['id']);
    if (!parsed.success) throw new AppError('NOT_FOUND', 404, 'File not found');
    const file = await readFile(deps, actorOf(req), parsed.data);
    // صورة فقط ولا تُنفَّذ: نوع من البايتات، nosniff، وCSP تمنع أي سكربت. Image only, never executable.
    res
      .status(200)
      .set({
        'Content-Type': file.mime,
        'Content-Length': String(file.content.length),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Disposition': `inline; filename="${parsed.data}.${imageExtension(file.mime)}"`,
        // خاص بالمتصفح فقط: لا ذاكرة وسيطة مشتركة. Browser-private only: no shared cache.
        'Cache-Control': 'private, max-age=3600',
        ETag: `"${file.sha256}"`,
      })
      .send(file.content);
  });

  return router;
};
