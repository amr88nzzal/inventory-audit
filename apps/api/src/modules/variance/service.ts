import type {
  CreateVarianceReasonInput,
  SetVarianceThresholdInput,
  UpdateVarianceReasonInput,
} from '@inventory/shared';
import type { Kysely, Transaction } from 'kysely';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';

export interface Actor {
  companyId: string;
  userId: string;
}
export interface VarianceDeps {
  db: Kysely<Database>;
}
type Trx = Transaction<Database>;

export interface ReasonView {
  id: string;
  name: string;
  active: boolean;
  version: number;
}
export interface SettingsView {
  // null = الاعتماد معطَّل. null = approval is off.
  threshold: string | null;
  version: number;
}

const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';
const notFound = (): AppError => new AppError('NOT_FOUND', 404, 'Reason not found');
const toReason = (r: {
  id: string;
  name: string;
  active: boolean;
  version: number;
}): ReasonView => ({
  id: r.id,
  name: r.name,
  active: r.active,
  version: r.version,
});

export const listReasons = (
  deps: VarianceDeps,
  actor: Actor,
  onlyActive: boolean,
): Promise<ReasonView[]> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    let q = trx.selectFrom('variance_reasons').selectAll().where('deleted_at', 'is', null);
    if (onlyActive) q = q.where('active', '=', true);
    return (await q.orderBy('name').orderBy('id').execute()).map(toReason);
  });

export const createReason = async (
  deps: VarianceDeps,
  actor: Actor,
  input: CreateVarianceReasonInput,
): Promise<ReasonView> => {
  try {
    return await withTenant(deps.db, actor, async ({ trx }) => {
      const row = await trx
        .insertInto('variance_reasons')
        .values({
          id: newId(),
          company_id: actor.companyId,
          name: input.name,
          created_by: actor.userId,
          updated_by: actor.userId,
          deleted_at: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await recordAudit(trx, actor, {
        action: 'variance.reason_create',
        entityType: 'variance_reason',
        entityId: row.id,
        details: { name: row.name },
      });
      return toReason(row);
    });
  } catch (err) {
    if (isUniqueViolation(err))
      throw new AppError('REASON_NAME_TAKEN', 409, 'A reason with this name already exists');
    throw err;
  }
};

const load = async (trx: Trx, id: string) => {
  const row = await trx
    .selectFrom('variance_reasons')
    .selectAll()
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw notFound();
  return row;
};

export const updateReason = async (
  deps: VarianceDeps,
  actor: Actor,
  id: string,
  input: UpdateVarianceReasonInput,
): Promise<ReasonView> => {
  try {
    return await withTenant(deps.db, actor, async ({ trx }) => {
      const current = await load(trx, id);
      // القفل المتفائل. Optimistic lock.
      const row = await trx
        .updateTable('variance_reasons')
        .set((eb) => ({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
          version: eb('version', '+', 1),
          updated_at: new Date(),
          updated_by: actor.userId,
        }))
        .where('id', '=', id)
        .where('version', '=', input.version)
        .returningAll()
        .executeTakeFirst();
      if (!row)
        throw new AppError('VERSION_CONFLICT', 409, 'The reason was changed by someone else', {
          currentVersion: current.version,
        });
      await recordAudit(trx, actor, {
        action: 'variance.reason_update',
        entityType: 'variance_reason',
        entityId: id,
        details: { name: row.name, active: row.active },
      });
      return toReason(row);
    });
  } catch (err) {
    if (isUniqueViolation(err))
      throw new AppError('REASON_NAME_TAKEN', 409, 'A reason with this name already exists');
    throw err;
  }
};

// حذف ناعم: الاعتمادات القديمة تبقى تشير إلى السبب. Soft delete: old approvals keep pointing at the reason.
export const deleteReason = (deps: VarianceDeps, actor: Actor, id: string): Promise<void> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    await load(trx, id);
    const now = new Date();
    await trx
      .updateTable('variance_reasons')
      .set({ deleted_at: now, updated_at: now, updated_by: actor.userId })
      .where('id', '=', id)
      .execute();
    await recordAudit(trx, actor, {
      action: 'variance.reason_delete',
      entityType: 'variance_reason',
      entityId: id,
    });
  });

export const readThreshold = async (trx: Trx): Promise<string | null> =>
  (await trx.selectFrom('variance_settings').select('approval_threshold').executeTakeFirst())
    ?.approval_threshold ?? null;

export const getSettings = (deps: VarianceDeps, actor: Actor): Promise<SettingsView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const row = await trx.selectFrom('variance_settings').selectAll().executeTakeFirst();
    return { threshold: row?.approval_threshold ?? null, version: row?.version ?? 0 };
  });

export const setThreshold = (
  deps: VarianceDeps,
  actor: Actor,
  input: SetVarianceThresholdInput,
): Promise<SettingsView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const row = await trx
      .insertInto('variance_settings')
      .values({
        company_id: actor.companyId,
        approval_threshold: input.threshold,
        updated_by: actor.userId,
      })
      .onConflict((oc) =>
        oc.column('company_id').doUpdateSet((eb) => ({
          approval_threshold: input.threshold,
          version: eb('variance_settings.version', '+', 1),
          updated_at: new Date(),
          updated_by: actor.userId,
        })),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    await recordAudit(trx, actor, {
      action: 'variance.threshold_set',
      entityType: 'variance_settings',
      details: { threshold: input.threshold },
    });
    return { threshold: row.approval_threshold, version: row.version };
  });
