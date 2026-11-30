// الواجهة العامة لوحدة الملفات: لا يستورد غيرها من ملفاتها الداخلية.
// The files module's public surface: nothing imports its internal files directly.
import type { Router } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../../db';
import type { RequirePermission } from '../rbac';
import { createFileRouter } from './routes';

export const createFilesModule = (deps: {
  db: Kysely<Database>;
  requirePermission: RequirePermission;
}): { router: Router } => ({
  router: createFileRouter({ db: deps.db }, deps.requirePermission),
});
