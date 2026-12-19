import { escapeLike, offsetOf, pageMeta, paginationSchema } from '@inventory/shared';
import { Router } from 'express';
import type { Request } from 'express';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { PermissionService, RequirePermission } from '../rbac';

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

// مفاتيح تفاصيل تكشف الفرق أو قيمته أو حجم ما عُلِّم/صُدِّر في أحداث المهام (اعتماد فرق، إغلاق، إعادة عدّ، تصدير).
// من لا يملك inventory.task.read_all يرى السجل منقّحاً منها ويبقى مفيداً (الفعل والفاعل ورقم المهمة والأسباب)؛
// حامل read_all يراها كاملة كما النتائج نفسها.
// Detail keys that reveal the variance, its value, or how much was flagged/exported in task events (variance
// approval, close, recount, export). Without inventory.task.read_all the log is redacted of them yet stays
// useful (action, actor, task number, reasons); a read_all holder sees them in full, like the results.
const VARIANCE_DETAIL_KEYS = new Set([
  'difference',
  'value',
  'flagged',
  'acknowledgedFlagged',
  'items',
  'rows',
]);

const redactDetails = (details: unknown, seeAll: boolean): unknown => {
  if (seeAll || details === null || typeof details !== 'object' || Array.isArray(details))
    return details;
  return Object.fromEntries(
    Object.entries(details).filter(([key]) => !VARIANCE_DETAIL_KEYS.has(key)),
  );
};

// للقراءة فقط: لا مسار كتابة، فالسجل يُكتب من الخادم عند الأحداث وحدها.
// Read-only: there is no write route; the log is written by the server on events only.
export const createAuditRouter = (
  deps: { db: Kysely<Database>; permissions: PermissionService },
  requirePermission: RequirePermission,
): Router => {
  const router = Router();
  router.get('/audit-log', requirePermission('identity.audit.read'), async (req: Request, res) => {
    const auth = req.auth;
    if (!auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
    const q = parseInput(querySchema, req.query);
    const seeAll = (await deps.permissions.forUser(auth)).has('inventory.task.read_all');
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
        details: redactDetails(r.details, seeAll),
        actorId: r.actor_id,
        actorName: r.actor_name,
        createdAt: r.created_at.toISOString(),
      })),
      meta: pageMeta(q.page, q.pageSize, out.total),
    });
  });
  return router;
};
