import { createUserSchema, updateUserSchema, userListQuerySchema } from '@inventory/shared';
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { RequirePermission } from '../rbac';
import { createUser, getUser, listUsers, resetPassword, updateUser } from './service';
import type { Actor, UserDeps } from './service';

const uuidSchema = z.uuid();
// معرّف غير صالح = سجل غير موجود (404). A malformed id is a missing record (404).
const idParam = (req: Request): string => {
  const parsed = uuidSchema.safeParse(req.params['id']);
  if (!parsed.success) throw new AppError('NOT_FOUND', 404, 'Not found');
  return parsed.data;
};
const actorOf = (req: Request): Actor => {
  const auth = req.auth;
  if (!auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
  return { companyId: auth.companyId, userId: auth.userId };
};

export const createUsersRouter = (deps: UserDeps, requirePermission: RequirePermission): Router => {
  const router = Router();

  router.get('/users', requirePermission('identity.user.read'), async (req, res) => {
    const { data, meta } = await listUsers(
      deps,
      actorOf(req),
      parseInput(userListQuerySchema, req.query),
    );
    res.json({ data, meta });
  });

  // كلمة المرور المؤقتة تُعرض مرة واحدة: نمنع التخزين المؤقت للاستجابة. The temporary password is shown once: forbid caching.
  router.post('/users', requirePermission('identity.user.create'), async (req, res) => {
    const out = await createUser(deps, actorOf(req), parseInput(createUserSchema, req.body));
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ data: out, meta: {} });
  });

  router.get('/users/:id', requirePermission('identity.user.read'), async (req, res) => {
    res.json({ data: await getUser(deps, actorOf(req), idParam(req)), meta: {} });
  });

  router.patch('/users/:id', requirePermission('identity.user.update'), async (req, res) => {
    const input = parseInput(updateUserSchema, req.body);
    res.json({ data: await updateUser(deps, actorOf(req), idParam(req), input), meta: {} });
  });

  router.post(
    '/users/:id/reset-password',
    requirePermission('identity.user.reset_password'),
    async (req, res) => {
      const out = await resetPassword(deps, actorOf(req), idParam(req));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ data: out, meta: {} });
    },
  );

  return router;
};
