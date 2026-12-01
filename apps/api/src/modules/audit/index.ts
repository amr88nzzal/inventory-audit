// الواجهة العامة لوحدة سجل التدقيق. The audit module's public surface.
import type { Router } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../../db';
import type { RequirePermission } from '../rbac';
import { createAuditRouter } from './routes';

export { recordAudit } from './record';
export type { AuditEntry } from './record';

export const createAuditModule = (deps: {
  db: Kysely<Database>;
  requirePermission: RequirePermission;
}): { router: Router } => ({ router: createAuditRouter({ db: deps.db }, deps.requirePermission) });
