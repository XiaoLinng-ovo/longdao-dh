import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { S3CompatibleStorage, type PutObjectRequest } from '../apps/server/src/infrastructure/storage.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('product images upload and preview without browser access to private storage', {
  skip: !process.env.DATABASE_URL, timeout: 120000,
}, async t => {
  const dispose = await billingTestDatabase();
  const original = { putObject: S3CompatibleStorage.prototype.putObject, deleteObject: S3CompatibleStorage.prototype.deleteObject, openObject: S3CompatibleStorage.prototype.openObject, inspectObject:S3CompatibleStorage.prototype.inspectObject };
  const files = new Map<string, Buffer>(); const removed: string[] = [];
  let storageOffline = false;
  S3CompatibleStorage.prototype.putObject = async function (input: PutObjectRequest) {
    if (storageOffline) throw new Error('Storage connection refused');
    const bytes = Buffer.from(input.body); files.set(input.objectKey, bytes);
    return { bucket: this.defaultBucket, objectKey: input.objectKey, byteSize: bytes.length };
  };
  S3CompatibleStorage.prototype.inspectObject=async(_bucket,key)=>files.has(key)?{byteSize:files.get(key)!.length}:null;
  S3CompatibleStorage.prototype.deleteObject = async (_bucket, key) => { removed.push(key); return files.delete(key); };
  S3CompatibleStorage.prototype.openObject = async (_bucket, key) => ({ body: Readable.from([files.get(key)!]) as Awaited<ReturnType<typeof original.openObject>>['body'], contentLength: files.get(key)!.length, contentRange:undefined });
  const app = buildApp(); app.log.level = 'silent';
  const org = randomUUID(), workspace = randomUUID(), otherWorkspace = randomUUID();
  let cookie = '', otherCookie = '', reviewerCookie = '';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM1sAAAAASUVORK5CYII=', 'base64');
  const upload = (bytes = png, mimeType = 'image/png', extra: Record<string, string> = {}) => app.inject({
    method: 'POST', url: '/api/v1/assets/images', payload: bytes,
    headers: { cookie, origin: 'http://localhost:5173', 'content-type': mimeType, ...extra },
  });
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Image upload test']);
    for (const id of [workspace, otherWorkspace]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, org, 'Image upload fixture']);
    for (const [scope, role] of [[workspace, 'brand_operator'], [otherWorkspace, 'brand_operator'], [workspace, 'reviewer']]) {
      const user = randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', 'Image upload fixture']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [user, scope, role]);
      const session = await createSession(user, scope);
      if (role === 'reviewer') reviewerCookie = 'ld_session=' + session.token;
      else if (scope === workspace) cookie = 'ld_session=' + session.token;
      else otherCookie = 'ld_session=' + session.token;
    }

    await t.test('stores bytes, measured size, workspace ownership, checksum and audit record', async () => {
      const result = await upload(); assert.equal(result.statusCode, 201, result.body);
      const asset = result.json().data;
      assert.equal(asset.workspaceId, workspace); assert.equal(asset.mimeType, 'image/png');
      assert.equal(Number(asset.byteSize), png.length); assert.equal(asset.status, 'ready');
      assert.match(asset.objectKey, new RegExp('^' + workspace + '/product-reference/[a-f0-9-]+\\.png$'));
      assert.equal(asset.checksum, createHash('sha256').update(png).digest('hex'));
      assert.deepEqual(files.get(asset.objectKey), png);
      assert.equal((await query("SELECT 1 FROM audit_logs WHERE resource_id=$1 AND request_id=$2 AND action='asset.create'", [asset.id, result.json().requestId]))!.rowCount, 1);
      const preview = await app.inject({ method: 'GET', url: '/api/v1/assets/' + asset.id + '/content', headers: { cookie } });
      assert.equal(preview.statusCode, 200, preview.body); assert.deepEqual(preview.rawPayload, png);
      assert.equal(preview.headers.location, undefined); assert.equal(preview.headers['content-type'], 'image/png');
      assert.equal((await app.inject({ method: 'GET', url: '/api/v1/assets/' + asset.id + '/content', headers: { cookie: otherCookie } })).statusCode, 404);
    });

    await t.test('allows images above the default 1MB API limit and up to exactly 8MB', async () => {
      const jpeg = Buffer.alloc(8 * 1024 * 1024); jpeg.set([0xff, 0xd8, 0xff]);
      const result = await upload(jpeg, 'image/jpeg'); assert.equal(result.statusCode, 201, result.body);
      assert.equal(Number(result.json().data.byteSize), jpeg.length);
    });

    await t.test('accepts WebP with matching file headers', async () => {
      const result = await upload(Buffer.from('524946461a0000005745425056503820', 'hex'), 'image/webp');
      assert.equal(result.statusCode, 201, result.body);
    });

    await t.test('rejects oversized, empty, mismatched and unsupported bytes without storage writes', async () => {
      const before = files.size;
      const tooLarge = await upload(Buffer.alloc(8 * 1024 * 1024 + 1), 'image/jpeg');
      assert.equal(tooLarge.statusCode, 413, tooLarge.body); assert.match(tooLarge.json().error.message, /8MB/);
      for (const [bytes, type, status] of [[Buffer.alloc(0), 'image/png', 400], [png, 'image/jpeg', 400], [Buffer.from('<svg/>'), 'image/svg+xml', 415]] as const) {
        const result = await upload(bytes, type); assert.equal(result.statusCode, status, result.body);
      }
      assert.equal(files.size, before);
    });

    await t.test('requires login, writer permission and allowed origins before storage writes', async () => {
      const before = files.size;
      assert.equal((await upload(png, 'image/png', { cookie: '' })).statusCode, 401);
      assert.equal((await upload(png, 'image/png', { cookie: reviewerCookie })).statusCode, 403);
      assert.equal((await upload(png, 'image/png', { origin: 'https://untrusted.invalid' })).statusCode, 403);
      assert.equal((await upload(png, 'image/png', { origin: '' })).statusCode, 403);
      assert.equal(files.size, before);
    });

    await t.test('reports storage outages without creating ready assets', async () => {
      const before = (await query('SELECT count(*) FROM assets'))!.rows[0].count;
      storageOffline = true;
      try {
        const result = await upload(Buffer.concat([png,Buffer.from('offline fixture')])); assert.equal(result.statusCode, 503, result.body);
        assert.equal(result.json().error.code, 'STORAGE_UNAVAILABLE');
        assert.equal((await query('SELECT count(*) FROM assets'))!.rows[0].count, before);
      } finally { storageOffline = false; }
    });

    await t.test('cleans up newly uploaded objects if the database transaction fails', async () => {
      await query("CREATE FUNCTION reject_image_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END; $$");
      await query('CREATE TRIGGER reject_image_fixture BEFORE INSERT ON assets FOR EACH ROW EXECUTE FUNCTION reject_image_fixture()');
      const before = files.size;
      const result = await upload(Buffer.concat([png,Buffer.from('registration failure fixture')])); assert.equal(result.statusCode, 500, result.body);
      assert.equal(result.json().error.code, 'ASSET_REGISTRATION_FAILED');
      assert.equal(files.size, before); assert.equal(removed.length, 1);
    });
  } finally {
    await app.close(); Object.assign(S3CompatibleStorage.prototype, original); await dispose();
  }
});
