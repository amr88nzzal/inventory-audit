import { escapeLike, offsetOf, pageMeta, paginationSchema } from '@inventory/shared';
import { Router } from 'express';
import type { Request } from 'express';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { RequirePermission } from '../rbac';

const querySchema = paginationSchema.extend({
  action: z
    .string()
    .regex(/^[a-z_]+(\.[a-z_]+)?$/)
    .optional(),
  actorId: z.uuid().optional(),
  entityId: z.uuid().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

// للقراءة فقط: لا مسار كتابة، فالسجل يُكتب من الخادم عند الأحداث وحدها.
// Read-only: there is no write route; the log is written by the server on events only.
export const createAuditRouter = (
  deps: { db: Kysely<Database> },
  requirePermission: RequirePermission,
): Router => {
  const router = Router();
  router.get('/audit-log', requirePermission('identity.audit.read'), async (req: Request, res) => {
    const auth = req.auth;
    if (!auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
    const q = parseInput(querySchema, req.query);
    const out = await withTenant(deps.db, auth, async ({ trx }) => {
      let base = trx.selectFrom('audit_log as a');
      if (q.action)
        base = q.action.includes('.')
          ? base.where('a.action', '=', q.action)
          : base.where('a.action', 'like', `${escapeLike(q.action)}.%`);
      if (q.actorId) base = base.where('a.actor_id', '=', q.actorId);
      if (q.entityId) base = base.where('a.entity_id', '=', q.entityId);
      if (q.from) base = base.where('a.created_at', '>=', new Date(q.from));
      if (q.to) base = base.where('a.created_at', '<=', new Date(q.to));
      const total = Number(
        (await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n,
      );
      const rows = await base
        .leftJoin('users as u', 'u.id', 'a.actor_id')
        .select([
          'a.id',
          'a.action',
          'a.entity_type',
          'a.entity_id',
          'a.details',
          'a.created_at',
          'a.actor_id',
          'u.display_name as actor_name',
        ])
        .orderBy('a.created_at', 'desc')
        .orderBy('a.id', 'desc')
        .limit(q.pageSize)
        .offset(offsetOf(q.page, q.pageSize))
        .execute();
      return { rows, total };
    });
    res.json({
      data: out.rows.map((r) => ({
        id: r.id,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        details: r.details,
        actorId: r.actor_id,
        actorName: r.actor_name,
        createdAt: r.created_at.toISOString(),
      })),
      meta: pageMeta(q.page, q.pageSize, out.total),
    });
  });
  return router;
};
