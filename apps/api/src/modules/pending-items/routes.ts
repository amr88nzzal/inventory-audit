import {
  approvePendingItemSchema,
  createPendingItemSchema,
  linkPendingItemSchema,
  pendingItemListQuerySchema,
  rejectPendingItemSchema,
} from '@inventory/shared';
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { PermissionService, RequirePermission } from '../rbac';
import {
  approvePendingItem,
  createPendingItem,
  getPendingItem,
  linkPendingItem,
  listPendingItems,
  rejectPendingItem,
} from './service';
import type { Actor, PendingDeps } from './service';

const uuidSchema = z.uuid();
const actorOf = (req: Request): Actor => {
  const auth = req.auth;
  if (!auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
  return { companyId: auth.companyId, userId: auth.userId };
};
const idParam = (req: Request): string => {
  const parsed = uuidSchema.safeParse(req.params['id']);
  if (!parsed.success) throw new AppError('NOT_FOUND', 404, 'Pending item not found');
  return parsed.data;
};

export const createPendingItemRouter = (
  deps: PendingDeps,
  permissions: PermissionService,
  requirePermission: RequirePermission,
): Router => {
  const router = Router();
  // read_all يسمح بتسجيل سياق مهمة غير مسندة للمسجّل. read_all allows registering
  // context for a task the registrar is not assigned to.
  const seesAll = async (req: Request): Promise<boolean> =>
    (await permissions.forUser(actorOf(req))).has('inventory.task.read_all');

  router.post(
    '/pending-items',
    requirePermission('inventory.pending_item.create'),
    async (req, res) => {
      const input = parseInput(createPendingItemSchema, req.body);
      res.status(201).json({
        data: await createPendingItem(deps, actorOf(req), input, await seesAll(req)),
        meta: {},
      });
    },
  );

  router.get(
    '/pending-items',
    requirePermission('inventory.pending_item.read'),
    async (req, res) => {
      const q = parseInput(pendingItemListQuerySchema, req.query);
      const { data, meta } = await listPendingItems(deps, actorOf(req), q);
      res.json({ data, meta });
    },
  );

  router.get(
    '/pending-items/:id',
    requirePermission('inventory.pending_item.read'),
    async (req, res) => {
      res.json({ data: await getPendingItem(deps, actorOf(req), idParam(req)), meta: {} });
    },
  );

  // الاعتماد ينشئ صنفاً فيلزم الصلاحيتان معاً. Approval creates an item, so both permissions are required.
  router.post(
    '/pending-items/:id/approve',
    requirePermission('inventory.pending_item.review', 'inventory.item.create'),
    async (req, res) => {
      const input = parseInput(approvePendingItemSchema, req.body);
      const r = await approvePendingItem(deps, actorOf(req), idParam(req), input);
      res.json({ data: r.pending, meta: { itemId: r.itemId } });
    },
  );

  // الربط يضيف باركوداً بديلاً لصنف قائم فيلزم تعديل الأصناف مع المراجعة. Linking adds an alias to an existing item, so item update is required too.
  router.post(
    '/pending-items/:id/link',
    requirePermission('inventory.pending_item.review', 'inventory.item.update'),
    async (req, res) => {
      const input = parseInput(linkPendingItemSchema, req.body);
      res.json({ data: await linkPendingItem(deps, actorOf(req), idParam(req), input), meta: {} });
    },
  );

  router.post(
    '/pending-items/:id/reject',
    requirePermission('inventory.pending_item.review'),
    async (req, res) => {
      const input = parseInput(rejectPendingItemSchema, req.body);
      res.json({
        data: await rejectPendingItem(deps, actorOf(req), idParam(req), input),
        meta: {},
      });
    },
  );

  return router;
};
