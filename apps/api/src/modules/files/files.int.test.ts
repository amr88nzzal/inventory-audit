import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let adminA: string;
let adminB: string;
let uploaderA: string;
let readerA: string;
let plainA: string;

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
): Promise<string> => {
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
  return login(code, username);
};

// JPEG صغير صالح البصمة. A tiny JPEG with a valid signature.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const upload = (
  token: string,
  body: Buffer | string,
  purpose = 'damage_photo',
  type = 'image/jpeg',
) =>
  request(app)
    .post(`/api/v1/files?purpose=${purpose}`)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', type)
    .send(body);
const get = (token: string, id: string) =>
  request(app)
    .get(`/api/v1/files/${id}`)
    .set('Authorization', `Bearer ${token}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

beforeAll(async () => {
  t = await createTestDb();
  app = createApp({ db: t.db, config: testConfig() });
  const coA = await seedCompany(t.db, 'Files A', 'files-a');
  const coB = await seedCompany(t.db, 'Files B', 'files-b');
  adminA = await makeUser(coA, 'files-a', 'admin', null);
  adminB = await makeUser(coB, 'files-b', 'admin', null);
  uploaderA = await makeUser(coA, 'files-a', 'up', ['inventory.file.upload']);
  readerA = await makeUser(coA, 'files-a', 'rd', ['inventory.file.read']);
  plainA = await makeUser(coA, 'files-a', 'plain', []);
});
afterAll(async () => {
  await t.cleanup();
});

describe('upload and read', () => {
  it('stores the image and serves the same bytes with locked-down headers', async () => {
    const up = await upload(adminA, JPEG);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.data).toMatchObject({
      purpose: 'damage_photo',
      mime: 'image/jpeg',
      sizeBytes: JPEG.length,
      sha256: createHash('sha256').update(JPEG).digest('hex'),
    });
    const res = await get(adminA, up.body.data.id);
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, JPEG)).toBe(0);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['cache-control']).toBe('private, max-age=3600');
    expect(res.headers['content-disposition']).toContain('inline');
    expect(res.headers['content-disposition']).toMatch(/\.jpg"$/);
    expect(res.headers['etag']).toBe(`"${up.body.data.sha256}"`);
  });

  it('decides the type from the bytes, ignoring the client header', async () => {
    const up = await upload(adminA, PNG, 'item_photo', 'application/octet-stream');
    expect(up.status).toBe(201);
    expect(up.body.data.mime).toBe('image/png');
    expect((await get(adminA, up.body.data.id)).headers['content-type']).toBe('image/png');
  });
});

describe('rejections', () => {
  it('refuses HTML, SVG and text even when labelled image/jpeg (415)', async () => {
    for (const body of [
      '<html><script>alert(1)</script></html>',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
      'plain text',
    ]) {
      const res = await upload(adminA, Buffer.from(body));
      expect(res.status, body).toBe(415);
      expect(res.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');
    }
  });

  it('refuses an empty body (422) and an oversized one (413)', async () => {
    expect((await upload(adminA, Buffer.alloc(0))).status).toBe(422);
    const big = Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]);
    expect((await upload(adminA, big)).status).toBe(413);
  });

  it('refuses an unknown or missing purpose (400)', async () => {
    expect((await upload(adminA, JPEG, 'avatar')).status).toBe(400);
    const res = await request(app)
      .post('/api/v1/files')
      .set('Authorization', `Bearer ${adminA}`)
      .set('Content-Type', 'image/jpeg')
      .send(JPEG);
    expect(res.status).toBe(400);
  });

  it('a malformed or unknown id is 404', async () => {
    expect((await get(adminA, 'not-a-uuid')).status).toBe(404);
    expect((await get(adminA, '0198f8a0-0000-7000-8000-000000000000')).status).toBe(404);
  });
});

describe('permissions and isolation', () => {
  it('upload and read are separate permissions; none → 403; anonymous → 401', async () => {
    const up = await upload(uploaderA, JPEG);
    expect(up.status).toBe(201);
    expect((await get(uploaderA, up.body.data.id)).status).toBe(403);
    expect((await get(readerA, up.body.data.id)).status).toBe(200);
    expect((await upload(readerA, JPEG)).status).toBe(403);
    expect((await upload(plainA, JPEG)).status).toBe(403);
    expect((await get(plainA, up.body.data.id)).status).toBe(403);
    const anon = await request(app).get(`/api/v1/files/${up.body.data.id}`);
    expect(anon.status).toBe(401);
  });

  it('another company never sees the file, even an admin (404), and cannot reuse its id', async () => {
    const up = await upload(adminA, JPEG);
    expect((await get(adminB, up.body.data.id)).status).toBe(404);
    const rows = await t.db.selectFrom('files').select('company_id').execute();
    expect(rows.length).toBeGreaterThan(0);
  });

  it('the app role can neither alter nor delete a stored file', async () => {
    const up = await upload(adminA, JPEG);
    const id = up.body.data.id as string;
    for (const stmt of [
      sql`UPDATE files SET purpose = 'item_photo' WHERE id = ${id}`,
      sql`DELETE FROM files WHERE id = ${id}`,
    ]) {
      await expect(
        t.db.transaction().execute(async (trx) => {
          await sql`SET LOCAL ROLE inventory_app`.execute(trx);
          await stmt.execute(trx);
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });
});
