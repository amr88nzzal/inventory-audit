// الواجهة العامة لوحدة المواد غير المعرّفة. The pending-items module's public surface.
import type { Router } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../../db';
import type { RequirePermission } from '../rbac';
import { createPendingItemRouter } from './routes';

export const createPendingItemsModule = (deps: {
  db: Kysely<Database>;
  requirePermission: RequirePermission;
}): { router: Router } => ({
  router: createPendingItemRouter({ db: deps.db }, deps.requirePermission),
});
