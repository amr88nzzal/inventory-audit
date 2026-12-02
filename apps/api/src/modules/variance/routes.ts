import {
  createVarianceReasonSchema,
  setVarianceThresholdSchema,
  updateVarianceReasonSchema,
} from '@inventory/shared';
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { RequirePermission } from '../rbac';
import {
  createReason,
  deleteReason,
  getSettings,
  listReasons,
  setThreshold,
  updateReason,
} from './service';
import type { Actor, VarianceDeps } from './service';

const uuidSchema = z.uuid();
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
const listQuery = z.object({ active: z.enum(['true', 'false']).optional() });

export const createVarianceRouter = (
  deps: VarianceDeps,
  requirePermission: RequirePermission,
): Router => {
  const router = Router();

  // القراءة لكل من يعمل على المهام (القائمة مرجعية لا حساسة)؛ الكتابة والحد للمدير فقط.
  // Reading is for anyone working on tasks (a reference list, not sensitive); writing and the threshold are for the manager only.
  router.get('/variance/reasons', requirePermission('inventory.task.read'), async (req, res) => {
    const q = parseInput(listQuery, req.query);
    res.json({ data: await listReasons(deps, actorOf(req), q.active === 'true'), meta: {} });
  });

  router.post(
    '/variance/reasons',
    requirePermission('inventory.variance.configure'),
    async (req, res) => {
      const input = parseInput(createVarianceReasonSchema, req.body);
      res.status(201).json({ data: await createReason(deps, actorOf(req), input), meta: {} });
    },
  );

  router.patch(
    '/variance/reasons/:id',
    requirePermission('inventory.variance.configure'),
    async (req, res) => {
      const input = parseInput(updateVarianceReasonSchema, req.body);
      res.json({ data: await updateReason(deps, actorOf(req), idParam(req), input), meta: {} });
    },
  );

  router.delete(
    '/variance/reasons/:id',
    requirePermission('inventory.variance.configure'),
    async (req, res) => {
      await deleteReason(deps, actorOf(req), idParam(req));
      res.json({ data: { deleted: true }, meta: {} });
    },
  );

  router.get(
    '/variance/settings',
    requirePermission('inventory.variance.configure'),
    async (req, res) => {
      res.json({ data: await getSettings(deps, actorOf(req)), meta: {} });
    },
  );

  router.put(
    '/variance/settings',
    requirePermission('inventory.variance.configure'),
    async (req, res) => {
      const input = parseInput(setVarianceThresholdSchema, req.body);
      res.json({ data: await setThreshold(deps, actorOf(req), input), meta: {} });
    },
  );

  return router;
};
