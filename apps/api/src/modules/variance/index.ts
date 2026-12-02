// الواجهة العامة لوحدة اعتماد الفروقات: الأسباب والحد. لا يستورد غيرها من ملفاتها الداخلية.
// The variance-approval module's public surface: reasons and the threshold. Nothing imports its internal files.
import type { Router } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../../db';
import type { RequirePermission } from '../rbac';
import { createVarianceRouter } from './routes';

export const createVarianceModule = (deps: {
  db: Kysely<Database>;
  requirePermission: RequirePermission;
}): { router: Router } => ({
  router: createVarianceRouter({ db: deps.db }, deps.requirePermission),
});

export { readThreshold } from './service';
