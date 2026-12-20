// الواجهة العامة لوحدة ربط نقطة البيع: لا يستورد غيرها من ملفاتها الداخلية.
// The POS-sync module's public surface: nothing imports its internal files directly.
import type { Router } from 'express';
import type { RequirePermission } from '../rbac';
import { createPosSyncRouter } from './routes';
import type { PosSyncDeps } from './service';

export const createPosSyncModule = (
  deps: PosSyncDeps & { requirePermission: RequirePermission },
): { router: Router } => ({
  router: createPosSyncRouter(deps, deps.requirePermission),
});

export type { PosFetch } from './client';
