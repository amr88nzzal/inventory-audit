import { posConnectionInputSchema } from '@inventory/shared';
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { RequirePermission } from '../rbac';
import {
  applySync,
  getConnection,
  listRuns,
  previewSync,
  saveConnection,
  syncTaskBalances,
  testConnection,
} from './service';
import type { Actor, PosSyncDeps } from './service';

const actorOf = (req: Request): Actor => {
  const auth = req.auth;
  if (!auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
  return { companyId: auth.companyId, userId: auth.userId };
};

// ربط نقطة البيع: الإعدادات بصلاحية configure والمزامنة بصلاحية sync، والأرصدة
// تحتاج صلاحية أرصدة المهمة أيضاً لأنها تكتب لقطتها.
// POS integration: settings need configure, syncing needs sync, and balances also
// need the task-balances permission because they write its snapshot.
export const createPosSyncRouter = (
  deps: PosSyncDeps,
  requirePermission: RequirePermission,
): Router => {
  const router = Router();

  router.get(
    '/pos-sync/connection',
    requirePermission('inventory.pos.configure'),
    async (req, res) => {
      res.json({ data: await getConnection(deps, actorOf(req)), meta: {} });
    },
  );
  router.put(
    '/pos-sync/connection',
    requirePermission('inventory.pos.configure'),
    async (req, res) => {
      const input = parseInput(posConnectionInputSchema, req.body);
      res.json({ data: await saveConnection(deps, actorOf(req), input), meta: {} });
    },
  );
  router.post('/pos-sync/test', requirePermission('inventory.pos.configure'), async (req, res) => {
    res.json({ data: await testConnection(deps, actorOf(req)), meta: {} });
  });
  router.post('/pos-sync/preview', requirePermission('inventory.pos.sync'), async (req, res) => {
    res.json({ data: await previewSync(deps, actorOf(req)), meta: {} });
  });
  router.post('/pos-sync/apply', requirePermission('inventory.pos.sync'), async (req, res) => {
    res.json({ data: await applySync(deps, actorOf(req)), meta: {} });
  });
  router.get('/pos-sync/runs', requirePermission('inventory.pos.sync'), async (req, res) => {
    res.json({ data: await listRuns(deps, actorOf(req)), meta: {} });
  });
  router.post(
    '/pos-sync/tasks/:id/balances',
    requirePermission('inventory.pos.sync'),
    requirePermission('inventory.task.balances'),
    async (req, res) => {
      const id = z.uuid().safeParse(req.params['id']);
      if (!id.success) throw new AppError('NOT_FOUND', 404, 'المهمة غير موجودة');
      res.json({ data: await syncTaskBalances(deps, actorOf(req), id.data), meta: {} });
    },
  );
  return router;
};
