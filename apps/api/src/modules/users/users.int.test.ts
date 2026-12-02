import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@inventory/shared';
import type { Permission } from '@inventory/shared';
import { createApp } from '../../app';
import { withTenant } from '../../db';
import { testConfig } from '../../testing/test-config';
import { createTestDb, seedCompany, seedLoginUser } from '../../testing/test-db';
import type { TestDb } from '../../testing/test-db';
import { ensureAdminRole, ensureRole, ensureUserRole } from '../rbac';

const PASSWORD = 'correct-horse-battery-9';
let t: TestDb;
let app: ReturnType<typeof createApp>;
let coA: string;
let coB: string;

const login = async (code: string, username: string): Promise<string> => {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ companyCode: code, username, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.accessToken as string;
};

const makeUser = async (
  companyId: string,
  code: string,
  username: string,
  perms: Permission[] | null,
): Promise<{ token: string; id: string }> => {
  const id = await seedLoginUser(t.db, companyId, username, PASSWORD);
  await withTenant(t.db, { companyId }, async ({ trx }) => {
    if (perms === null) {
      await ensureUserRole(trx, companyId, id, await ensureAdminRole(trx, companyId, null), null);
    } else if (perms.length > 0) {
      const role = await ensureRole(
        trx,
        companyId,
        { name: `r-${username}`, description: '', permissions: perms },
        null,
      );
      await ensureUserRole(trx, companyId, id, role, null);
    }
  });
  return { token: await login(code, username), id };
};

const as = (token: string) => ({
  get: (url: string) => request(app).get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
  post: (url: string, body: object = {}) =>
    request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (url: string, body: object = {}) =>
    request(app).patch(`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body),
  del: (url: string) =>
    request(app).delete(`/api/v1${url}`).set('Authorization', `Bearer ${token}`),
});

const USER_PERMS: Permission[] = [
  'identity.user.read',
  'identity.user.create',
  'identity.user.update',
  'identity.user.reset_password',
];
let adminA: { token: string; id: string };
let adminA2: { token: string; id: string };
let adminB: { token: string; id: string };
let hr: { token: string; id: string };
let plain: { token: string; id: string };

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  coA = await seedCompany(t.db, 'Users A', 'users-a');
  coB = await seedCompany(t.db, 'Users B', 'users-b');
  adminA = await makeUser(coA, 'users-a', 'admin', null);
  adminA2 = await makeUser(coA, 'users-a', 'admin2', null);
  adminB = await makeUser(coB, 'users-b', 'admin', null);
  hr = await makeUser(coA, 'users-a', 'hr', USER_PERMS);
  plain = await makeUser(coA, 'users-a', 'plain', ['inventory.warehouse.read']);
});
afterAll(async () => {
  await t.cleanup();
});

type U = {
  id: string;
  username: string;
  displayName: string;
  active: boolean;
  mustChangePassword: boolean;
  version: number;
  roles: { id: string; name: string }[];
};
const create = async (token: string, username: string, displayName = `اسم ${username}`) => {
  const res = await as(token).post('/users', { username, displayName });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { user: U; temporaryPassword: string };
};
const loginWith = (code: string, username: string, password: string) =>
  request(app).post('/api/v1/auth/login').send({ companyCode: code, username, password });
const revokedReasons = (userId: string): Promise<(string | null)[]> =>
  withTenant(t.db, { companyId: coA }, async ({ trx }) =>
    (
      await trx
        .selectFrom('sessions')
        .select('revoked_reason')
        .where('user_id', '=', userId)
        .execute()
    ).map((r) => r.revoked_reason),
  );

describe('users: permissions', () => {
  it('401 without a token and 403 without the permission, on every route', async () => {
    expect((await request(app).get('/api/v1/users')).status).toBe(401);
    const id = adminA.id;
    for (const r of [
      as(plain.token).get('/users'),
      as(plain.token).post('/users', { username: 'x1', displayName: 'x' }),
      as(plain.token).get(`/users/${id}`),
      as(plain.token).patch(`/users/${id}`, { version: 1, displayName: 'x' }),
      as(plain.token).post(`/users/${id}/reset-password`),
    ])
      expect((await r).status).toBe(403);
  });
});

describe('users: list and read', () => {
  it('lists with roles, paging, search, active filter and sort; hides other companies', async () => {
    const all = await as(hr.token).get('/users?pageSize=100');
    expect(all.status).toBe(200);
    const names = (all.body.data as U[]).map((u) => u.username);
    expect(names).toEqual(expect.arrayContaining(['admin', 'admin2', 'hr', 'plain']));
    const adminRow = (all.body.data as U[]).find((u) => u.username === 'admin') as U;
    expect(adminRow.roles.length).toBe(1);
    expect(all.body.meta.total).toBe(all.body.data.length);
    expect(JSON.stringify(all.body)).not.toMatch(/password_hash|passwordHash|"password"/);

    const page = await as(hr.token).get('/users?pageSize=2&page=2&sort=username');
    expect((page.body.data as U[]).length).toBe(2);
    const search = await as(hr.token).get('/users?q=ADMIN2');
    expect((search.body.data as U[]).map((u) => u.username)).toEqual(['admin2']);
    const frag = await as(hr.token).get('/users?q=adm%202');
    expect((frag.body.data as U[]).map((u) => u.username)).toEqual(['admin2']);
    const desc = await as(hr.token).get('/users?sort=username&dir=desc&pageSize=1');
    expect((desc.body.data as U[])[0]?.username).toBe('plain');
    // البحث بحرف % لا يطابق الكل. A literal % in the search matches nothing instead of everything.
    expect(((await as(hr.token).get('/users?q=%25')).body.data as U[]).length).toBe(0);
    expect((await as(hr.token).get('/users?active=false')).body.data).toEqual([]);

    const other = await as(adminB.token).get('/users?pageSize=100');
    expect((other.body.data as U[]).map((u) => u.username)).toEqual(['admin']);
  });

  it('get by id; another company or malformed id is 404', async () => {
    expect((await as(hr.token).get(`/users/${plain.id}`)).body.data.username).toBe('plain');
    expect((await as(adminB.token).get(`/users/${plain.id}`)).status).toBe(404);
    expect((await as(hr.token).get('/users/not-a-uuid')).status).toBe(404);
  });
});

describe('users: create', () => {
  it('creates with a temporary password shown once, no-store; first login forces a change', async () => {
    const res = await as(hr.token).post('/users', { username: 'Newbie', displayName: 'جديد' });
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { user, temporaryPassword } = res.body.data as { user: U; temporaryPassword: string };
    expect(temporaryPassword.length).toBeGreaterThanOrEqual(20);
    expect(user).toMatchObject({
      username: 'Newbie',
      active: true,
      mustChangePassword: true,
      roles: [],
    });
    // لا تُعاد في القراءة اللاحقة. Never returned by a later read.
    expect(JSON.stringify((await as(hr.token).get(`/users/${user.id}`)).body)).not.toContain(
      temporaryPassword,
    );
    const login = await loginWith('users-a', 'Newbie', temporaryPassword);
    expect(login.status).toBe(200);
    const blocked = await as(login.body.data.accessToken as string).get('/warehouses');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('two users get different temporary passwords', async () => {
    const a = await create(hr.token, 'pw-a');
    const b = await create(hr.token, 'pw-b');
    expect(a.temporaryPassword).not.toBe(b.temporaryPassword);
  });

  it('a duplicate username (any case) is 409; the same name is free in another company', async () => {
    await create(hr.token, 'dup');
    const again = await as(hr.token).post('/users', { username: 'DUP', displayName: 'x' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('USERNAME_TAKEN');
    expect(
      (await as(adminB.token).post('/users', { username: 'dup', displayName: 'x' })).status,
    ).toBe(201);
  });

  it('rejects unknown fields (companyId, password) and invalid input with 400', async () => {
    for (const body of [
      { username: 'x2', displayName: 'x', companyId: coB },
      { username: 'x2', displayName: 'x', password: 'abc' },
      { username: '', displayName: 'x' },
      { username: 'x2', displayName: '   ' },
    ])
      expect((await as(hr.token).post('/users', body)).status).toBe(400);
  });

  it('the user is created in the actor company whatever the body says', async () => {
    const out = await create(hr.token, 'mine');
    const row = await withTenant(t.db, { companyId: coA }, ({ trx }) =>
      trx
        .selectFrom('users')
        .select('company_id')
        .where('id', '=', out.user.id)
        .executeTakeFirstOrThrow(),
    );
    expect(row.company_id).toBe(coA);
  });
});

describe('users: update', () => {
  it('changes the display name and bumps the version; a stale version is 409', async () => {
    const { user } = await create(hr.token, 'upd1');
    const ok = await as(hr.token).patch(`/users/${user.id}`, {
      version: user.version,
      displayName: 'جديد',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ displayName: 'جديد', version: user.version + 1 });
    const stale = await as(hr.token).patch(`/users/${user.id}`, {
      version: user.version,
      displayName: 'x',
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('rejects an empty change, extra fields and another company user', async () => {
    const { user } = await create(hr.token, 'upd2');
    expect((await as(hr.token).patch(`/users/${user.id}`, { version: 1 })).status).toBe(400);
    expect(
      (
        await as(hr.token).patch(`/users/${user.id}`, {
          version: 1,
          displayName: 'x',
          username: 'y',
        })
      ).status,
    ).toBe(400);
    expect(
      (await as(adminB.token).patch(`/users/${user.id}`, { version: 1, displayName: 'x' })).status,
    ).toBe(404);
  });

  it('deactivation blocks sign-in at once, revokes sessions, and can be reversed', async () => {
    const { user, temporaryPassword } = await create(hr.token, 'deact');
    const login = await loginWith('users-a', 'deact', temporaryPassword);
    expect(login.status).toBe(200);
    const off = await as(hr.token).patch(`/users/${user.id}`, {
      version: user.version,
      active: false,
    });
    expect(off.status).toBe(200);
    expect(off.body.data.active).toBe(false);
    expect((await as(login.body.data.accessToken as string).get('/auth/me')).status).toBe(401);
    expect((await loginWith('users-a', 'deact', temporaryPassword)).status).toBe(401);
    expect(await revokedReasons(user.id)).toContain('user_deactivated');
    const on = await as(hr.token).patch(`/users/${user.id}`, {
      version: off.body.data.version,
      active: true,
    });
    expect(on.body.data.active).toBe(true);
    expect((await loginWith('users-a', 'deact', temporaryPassword)).status).toBe(200);
    expect(
      (await as(hr.token).get('/users?active=false')).body.data.map((u: U) => u.username),
    ).not.toContain('deact');
  });

  it('cannot deactivate yourself', async () => {
    const me = (await as(hr.token).get(`/users/${hr.id}`)).body.data as U;
    const res = await as(hr.token).patch(`/users/${hr.id}`, { version: me.version, active: false });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CANNOT_DEACTIVATE_SELF');
  });

  it('an admin can deactivate another admin while a third active admin remains', async () => {
    const a2 = (await as(adminA.token).get(`/users/${adminA2.id}`)).body.data as U;
    const res = await as(adminA.token).patch(`/users/${adminA2.id}`, {
      version: a2.version,
      active: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // نعيده نشطاً لبقية الاختبارات. Reactivate it for the other tests.
    const back = await as(adminA.token).patch(`/users/${adminA2.id}`, {
      version: res.body.data.version,
      active: true,
    });
    expect(back.body.data.active).toBe(true);
  });

  it('the last active admin cannot be deactivated even by a non-admin holding every permission', async () => {
    // مدير وحيد في شركة ثالثة، ومشغّل بدور مخصص يملك كل الصلاحيات (فلا يوقفه حارس التصعيد). A sole admin in a third company, and an operator with a custom all-permissions role (so the escalation guard does not stop them).
    const coC = await seedCompany(t.db, 'Users C', 'users-c');
    const soleAdmin = await makeUser(coC, 'users-c', 'sole', null);
    const op = await makeUser(coC, 'users-c', 'op', [...PERMISSIONS]);
    const target = (await as(op.token).get(`/users/${soleAdmin.id}`)).body.data as U;
    const res = await as(op.token).patch(`/users/${soleAdmin.id}`, {
      version: target.version,
      active: false,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LAST_ADMIN');
    // ما زال يدخل. Still able to sign in.
    expect((await loginWith('users-c', 'sole', PASSWORD)).status).toBe(200);
  });

  it('a user without admin-level permissions cannot edit or reset an admin (escalation)', async () => {
    const a1 = (await as(hr.token).get(`/users/${adminA.id}`)).body.data as U;
    const edit = await as(hr.token).patch(`/users/${adminA.id}`, {
      version: a1.version,
      displayName: 'x',
    });
    expect(edit.status).toBe(403);
    expect(edit.body.error.code).toBe('PERMISSION_ESCALATION');
    const reset = await as(hr.token).post(`/users/${adminA.id}/reset-password`);
    expect(reset.status).toBe(403);
    expect(reset.body.error.code).toBe('PERMISSION_ESCALATION');
    // كلمة مرور المدير لم تتغير. The admin's password is unchanged.
    expect((await loginWith('users-a', 'admin', PASSWORD)).status).toBe(200);
  });
});

describe('users: reset password', () => {
  it('sets a new temporary password, unlocks, revokes sessions; the old password stops working', async () => {
    const { user, temporaryPassword } = await create(hr.token, 'rst');
    expect((await loginWith('users-a', 'rst', temporaryPassword)).status).toBe(200);
    // قفل الحساب يدوياً ثم نتحقق من فتحه. Lock the account by hand, then verify it is unlocked.
    await withTenant(t.db, { companyId: coA }, ({ trx }) =>
      trx
        .updateTable('users')
        .set({ locked_until: new Date(Date.now() + 3_600_000), failed_login_count: 5 })
        .where('id', '=', user.id)
        .execute(),
    );
    expect((await loginWith('users-a', 'rst', temporaryPassword)).status).not.toBe(200);
    const res = await as(hr.token).post(`/users/${user.id}/reset-password`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const fresh = res.body.data.temporaryPassword as string;
    expect(fresh).not.toBe(temporaryPassword);
    expect(res.body.data.user).toMatchObject({ mustChangePassword: true, lockedUntil: null });
    expect((await loginWith('users-a', 'rst', temporaryPassword)).status).toBe(401);
    const again = await loginWith('users-a', 'rst', fresh);
    expect(again.status).toBe(200);
    expect(await revokedReasons(user.id)).toContain('password_reset');
  });

  it('not for yourself (409), unknown id and other company (404)', async () => {
    const self = await as(hr.token).post(`/users/${hr.id}/reset-password`);
    expect(self.status).toBe(409);
    expect(self.body.error.code).toBe('USE_CHANGE_PASSWORD');
    expect(
      (await as(hr.token).post('/users/00000000-0000-7000-8000-000000000001/reset-password'))
        .status,
    ).toBe(404);
    expect((await as(adminB.token).post(`/users/${plain.id}/reset-password`)).status).toBe(404);
  });
});
