// الواجهة العامة لوحدة المستخدمين: لا يستورد غيرها من ملفاتها الداخلية.
// The users module's public surface: nothing imports its internal files directly.
import type { Router } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../../db';
import type { PermissionService, RequirePermission } from '../rbac';
import { createUsersRouter } from './routes';

export const createUsersModule = (deps: {
  db: Kysely<Database>;
  permissions: PermissionService;
  requirePermission: RequirePermission;
  passwordHashLogN: number;
}): { router: Router } => ({
  router: createUsersRouter(
    { db: deps.db, permissions: deps.permissions, passwordHashLogN: deps.passwordHashLogN },
    deps.requirePermission,
  ),
});
