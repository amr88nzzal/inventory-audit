// الواجهة العامة لوحدة المواد غير المعرّفة. The pending-items module's public surface.
import type { Router } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../../db';
import type { PermissionService, RequirePermission } from '../rbac';
import { createPendingItemRouter } from './routes';

export const createPendingItemsModule = (deps: {
  db: Kysely<Database>;
  permissions: PermissionService;
  requirePermission: RequirePermission;
}): { router: Router } => ({
  router: createPendingItemRouter({ db: deps.db }, deps.permissions, deps.requirePermission),
});
