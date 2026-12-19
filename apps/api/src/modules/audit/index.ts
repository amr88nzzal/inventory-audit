// الواجهة العامة لوحدة سجل التدقيق. The audit module's public surface.
import type { Router } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../../db';
import type { PermissionService, RequirePermission } from '../rbac';
import { createAuditRouter } from './routes';

export { recordAudit } from './record';
export type { AuditEntry } from './record';

export const createAuditModule = (deps: {
  db: Kysely<Database>;
  permissions: PermissionService;
  requirePermission: RequirePermission;
}): { router: Router } => ({
  router: createAuditRouter({ db: deps.db, permissions: deps.permissions }, deps.requirePermission),
});
