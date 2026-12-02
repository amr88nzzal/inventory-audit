import { randomBytes } from 'node:crypto';
import { ADMIN_ROLE_CODE, escapeLike, offsetOf, pageMeta, rawSearchTerms } from '@inventory/shared';
import type { CreateUserInput, PageMeta, UpdateUserInput, UserListQuery } from '@inventory/shared';
import { sql } from 'kysely';
import type { Kysely, Transaction } from 'kysely';
import { newId, withTenant } from '../../db';
import type { Database } from '../../db';
import { AppError } from '../../errors';
import { recordAudit } from '../audit';
import { hashPassword } from '../auth';
import type { PermissionService } from '../rbac';

export interface Actor {
  companyId: string;
  userId: string;
}
export interface UserDeps {
  db: Kysely<Database>;
  permissions: PermissionService;
  passwordHashLogN: number;
}
type Trx = Transaction<Database>;

export interface UserView {
  id: string;
  username: string;
  displayName: string;
  active: boolean;
  mustChangePassword: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  version: number;
  createdAt: string;
  roles: { id: string; name: string }[];
}

const notFound = (): AppError => new AppError('NOT_FOUND', 404, 'User not found');
const generateTemporaryPassword = (): string => randomBytes(18).toString('base64url');
const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';

type Row = {
  id: string;
  username: string;
  display_name: string;
  active: boolean;
  must_change_password: boolean;
  locked_until: Date | null;
  last_login_at: Date | null;
  version: number;
  created_at: Date;
};
const COLUMNS = [
  'id',
  'username',
  'display_name',
  'active',
  'must_change_password',
  'locked_until',
  'last_login_at',
  'version',
  'created_at',
] as const;

const rolesOf = async (trx: Trx, ids: string[]): Promise<Map<string, UserView['roles']>> => {
  const map = new Map<string, UserView['roles']>();
  if (ids.length === 0) return map;
  const rows = await trx
    .selectFrom('user_roles as ur')
    .innerJoin('roles as r', 'r.id', 'ur.role_id')
    .select(['ur.user_id', 'r.id', 'r.name'])
    .where('ur.user_id', 'in', ids)
    .where('r.deleted_at', 'is', null)
    .orderBy('r.name')
    .execute();
  for (const r of rows)
    map.set(r.user_id, [...(map.get(r.user_id) ?? []), { id: r.id, name: r.name }]);
  return map;
};

const toView = (r: Row, roles: UserView['roles']): UserView => ({
  id: r.id,
  username: r.username,
  displayName: r.display_name,
  active: r.active,
  mustChangePassword: r.must_change_password,
  lockedUntil: r.locked_until ? r.locked_until.toISOString() : null,
  lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
  version: r.version,
  createdAt: r.created_at.toISOString(),
  roles,
});

export const listUsers = (
  deps: UserDeps,
  actor: Actor,
  query: UserListQuery,
): Promise<{ data: UserView[]; meta: PageMeta }> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    let q = trx.selectFrom('users').where('deleted_at', 'is', null);
    if (query.active) q = q.where('active', '=', query.active === 'true');
    if (query.q) {
      for (const w of rawSearchTerms(query.q)) {
        const like = `%${escapeLike(w)}%`;
        q = q.where((eb) =>
          eb.or([
            eb(sql`lower(username)`, 'like', like),
            eb(sql`lower(display_name)`, 'like', like),
          ]),
        );
      }
    }
    const total = Number(
      (await q.select(sql<string>`count(*)`.as('n')).executeTakeFirstOrThrow()).n,
    );
    const col = { username: 'username', displayName: 'display_name', createdAt: 'created_at' }[
      query.sort
    ] as 'username' | 'display_name' | 'created_at';
    const rows = await q
      .select([...COLUMNS])
      .orderBy(col, query.dir)
      .orderBy('id')
      .limit(query.pageSize)
      .offset(offsetOf(query.page, query.pageSize))
      .execute();
    const roles = await rolesOf(
      trx,
      rows.map((r) => r.id),
    );
    return {
      data: rows.map((r) => toView(r, roles.get(r.id) ?? [])),
      meta: pageMeta(query.page, query.pageSize, total),
    };
  });

const loadRow = async (trx: Trx, id: string, lock = false): Promise<Row> => {
  let q = trx
    .selectFrom('users')
    .select([...COLUMNS])
    .where('id', '=', id)
    .where('deleted_at', 'is', null);
  if (lock) q = q.forUpdate();
  const row = await q.executeTakeFirst();
  if (!row) throw notFound();
  return row;
};

export const getUser = (deps: UserDeps, actor: Actor, id: string): Promise<UserView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const row = await loadRow(trx, id);
    return toView(row, (await rolesOf(trx, [id])).get(id) ?? []);
  });

// كلمة المرور المؤقتة تُعرض مرة واحدة فقط ولا تُخزَّن إلا مجزَّأة؛ يجب تغييرها عند أول دخول.
// The temporary password is shown once only and stored only hashed; it must be changed at first sign-in.
export const createUser = async (
  deps: UserDeps,
  actor: Actor,
  input: CreateUserInput,
): Promise<{ user: UserView; temporaryPassword: string }> => {
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword, deps.passwordHashLogN);
  try {
    const user = await withTenant(deps.db, actor, async ({ trx }) => {
      const row = await trx
        .insertInto('users')
        .values({
          id: newId(),
          company_id: actor.companyId,
          username: input.username,
          display_name: input.displayName,
          active: true,
          password_hash: passwordHash,
          must_change_password: true,
          password_changed_at: null,
          locked_until: null,
          last_login_at: null,
          created_by: actor.userId,
          updated_by: actor.userId,
          deleted_at: null,
        })
        .returning([...COLUMNS])
        .executeTakeFirstOrThrow();
      return toView(row, []);
    });
    return { user, temporaryPassword };
  } catch (err) {
    if (isUniqueViolation(err))
      throw new AppError('USERNAME_TAKEN', 409, 'This username is already used in the company');
    throw err;
  }
};

// منع التصعيد: لا يعدّل أحد حساب من يملك صلاحيات لا يملكها هو، وإلا أخذ مدير فرعي حساب المدير بإعادة تعيين كلمة مروره.
// Escalation guard: nobody changes the account of a user holding permissions they lack, or a sub-admin could take over the admin by resetting their password.
const assertCanManage = async (deps: UserDeps, actor: Actor, targetId: string): Promise<void> => {
  if (targetId === actor.userId) return;
  const [mine, theirs] = await Promise.all([
    deps.permissions.forUser(actor),
    deps.permissions.forUser({ companyId: actor.companyId, userId: targetId }),
  ]);
  const beyond = [...theirs].filter((p) => !mine.has(p));
  if (beyond.length > 0)
    throw new AppError(
      'PERMISSION_ESCALATION',
      403,
      'You cannot manage a user with more permissions than yours',
    );
};

const revokeSessions = (
  trx: Trx,
  userId: string,
  reason: 'user_deactivated' | 'password_reset',
): Promise<unknown> =>
  trx
    .updateTable('sessions')
    .set({ revoked_at: new Date(), revoked_reason: reason })
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .execute();

export const updateUser = async (
  deps: UserDeps,
  actor: Actor,
  id: string,
  input: UpdateUserInput,
): Promise<UserView> =>
  withTenant(deps.db, actor, async ({ trx }) => {
    const current = await loadRow(trx, id, true);
    await assertCanManage(deps, actor, id);
    if (current.version !== input.version)
      throw new AppError('VERSION_CONFLICT', 409, 'The user was changed by someone else', {
        currentVersion: current.version,
      });
    const deactivating = input.active === false && current.active;
    if (deactivating) {
      if (id === actor.userId)
        throw new AppError('CANNOT_DEACTIVATE_SELF', 409, 'You cannot deactivate your own account');
      // حماية آخر مدير نشط: قفل صف دور المدير يسلسل عمليتين متزامنتين. Last active admin guard: locking the admin role row serializes two concurrent demotions.
      const adminRole = await trx
        .selectFrom('roles')
        .select('id')
        .where('code', '=', ADMIN_ROLE_CODE)
        .where('deleted_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (adminRole) {
        const isAdmin = await trx
          .selectFrom('user_roles')
          .select('user_id')
          .where('role_id', '=', adminRole.id)
          .where('user_id', '=', id)
          .executeTakeFirst();
        if (isAdmin) {
          const other = await trx
            .selectFrom('user_roles as ur')
            .innerJoin('users as u', 'u.id', 'ur.user_id')
            .select('ur.user_id')
            .where('ur.role_id', '=', adminRole.id)
            .where('ur.user_id', '!=', id)
            .where('u.deleted_at', 'is', null)
            .where('u.active', '=', true)
            .limit(1)
            .executeTakeFirst();
          if (!other)
            throw new AppError(
              'LAST_ADMIN',
              409,
              'The company must keep at least one active admin',
            );
        }
      }
    }
    const row = await trx
      .updateTable('users')
      .set({
        ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        version: sql<number>`version + 1`,
        updated_at: new Date(),
        updated_by: actor.userId,
      })
      .where('id', '=', id)
      .returning([...COLUMNS])
      .executeTakeFirstOrThrow();
    if (deactivating) await revokeSessions(trx, id, 'user_deactivated');
    return toView(row, (await rolesOf(trx, [id])).get(id) ?? []);
  });

// إعادة التعيين: كلمة جديدة مؤقتة، تُفتح الحساب المقفل، وتُلغى كل جلساته. لا تُستعمل على النفس (لها تغيير كلمة المرور).
// Reset: a new temporary password, unlock the account, revoke all its sessions. Not for yourself (use change-password).
export const resetPassword = async (
  deps: UserDeps,
  actor: Actor,
  id: string,
): Promise<{ user: UserView; temporaryPassword: string }> => {
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword, deps.passwordHashLogN);
  const user = await withTenant(deps.db, actor, async ({ trx }) => {
    await loadRow(trx, id, true);
    if (id === actor.userId)
      throw new AppError('USE_CHANGE_PASSWORD', 409, 'Use change-password for your own account');
    await assertCanManage(deps, actor, id);
    const row = await trx
      .updateTable('users')
      .set({
        password_hash: passwordHash,
        must_change_password: true,
        password_changed_at: null,
        failed_login_count: 0,
        locked_until: null,
        version: sql<number>`version + 1`,
        updated_at: new Date(),
        updated_by: actor.userId,
      })
      .where('id', '=', id)
      .returning([...COLUMNS])
      .executeTakeFirstOrThrow();
    await revokeSessions(trx, id, 'password_reset');
    await recordAudit(trx, actor, {
      action: 'user.reset_password',
      entityType: 'user',
      entityId: id,
    });
    return toView(row, (await rolesOf(trx, [id])).get(id) ?? []);
  });
  return { user, temporaryPassword };
};
