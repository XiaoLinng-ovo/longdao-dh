import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { StorageOperationError } from '../apps/server/src/infrastructure/storage-errors.js';
import { cacheRemoteVideoCover, CoverCacheWriteError } from '../apps/server/src/modules/video-cover-cache.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('operator failures: cover recovery and ordinary/recreation readiness', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const redis = process.env.REDIS_URL, shared = process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
  delete process.env.REDIS_URL;
  process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = '';
  const app = buildApp(); app.log.level = 'silent';
  const storage = getObjectStorage();
  const originals = { isConfigured: storage.isConfigured, ensureBucket: storage.ensureBucket, putObject: storage.putObject, checkObject: storage.checkObject, readObject: storage.readObject, deleteObject: storage.deleteObject };
  const originalFetch = globalThis.fetch;
  const org = randomUUID(), workspace = randomUUID(), other = randomUUID(), user = randomUUID(), material = randomUUID(), video = randomUUID(), product = randomUUID();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const freshUrl = 'https://p3-sign.douyinpic.com/regression.jpg';
  let token = '', otherToken = '', fetches = 0, storageFull = true;
  const objects = new Map<string, Buffer>();
  const counts = async () => (await query('SELECT count(*)::int AS n FROM assets'))!.rows[0].n;
  const inject = (path: string, auth = token) => app.inject({ method: 'GET', url: path, headers: auth ? { authorization: 'Bearer ' + auth } : {} });
  const call = async (method: 'GET' | 'POST', path: string, payload?: unknown) => {
    const r = await app.inject({ method, url: path, headers: { authorization: 'Bearer ' + token }, ...(payload ? { payload } : {}) });
    assert.equal(r.statusCode, 200, r.body); return r.json().data;
  };
  try {
    storage.isConfigured = () => true;
    storage.ensureBucket = async () => 'fixture';
    storage.checkObject = async (_bucket, key) => objects.has(key);
    storage.readObject = async (_bucket, key) => objects.get(key)!;
    storage.deleteObject = async (_bucket, key) => { objects.delete(key); };
    storage.putObject = async input => {
      if (storageFull) throw new StorageOperationError('STORAGE_CAPACITY_EXCEEDED', 'Fixture storage full', new Error('ENOSPC'));
      objects.set(input.objectKey, Buffer.from(input.body as Uint8Array));
      return { bucket: 'fixture', objectKey: input.objectKey, byteSize: jpeg.length };
    };
    globalThis.fetch = (async (input: unknown) => { assert.equal(new URL(String(input)).hostname, 'p3-sign.douyinpic.com'); fetches++; return new Response(jpeg); }) as typeof fetch;
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Operator failure regression']);
    for (const w of [workspace, other]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [w, org, 'Isolated fixture']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', 'Fixture operator']);
    for (const w of [workspace, other]) await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, w]);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','reference.mp4','video','video/mp4',10,'ready')", [video, workspace]);
    await query("INSERT INTO video_materials(id,workspace_id,asset_id,title,metadata) VALUES($1,$2,$3,'Unlinked reference',$4::jsonb)", [material, workspace, video, JSON.stringify({ coverUrl: freshUrl })]);
    token = (await createSession(user, workspace)).token;
    otherToken = (await createSession(user, other)).token;
    const coverPath = '/api/v1/video-materials/' + material + '/cover';

    await t.test('storage-full fallback serves validated bytes without falsely recording persistence', async () => {
      const before = await counts();
      const r = await inject(coverPath);
      assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.rawPayload, jpeg);
      assert.equal(String(r.headers['content-type']).split(';')[0], 'image/jpeg');
      assert.equal(r.headers['x-cover-cache'], 'not-persisted');
      assert.equal(r.headers['cache-control'], 'private, no-store');
      assert.equal(await counts(), before);
      const meta = (await query('SELECT metadata FROM video_materials WHERE id=$1', [material]))!.rows[0].metadata;
      assert.equal(meta.coverAssetId, undefined); assert.equal(meta.coverCacheStatus, undefined);
      await assert.rejects(cacheRemoteVideoCover(workspace, material, freshUrl), (e: unknown) => e instanceof CoverCacheWriteError);
      assert.equal(await counts(), before);
    });
    await t.test('unauthorized and foreign-workspace requests never fetch the remote image', async () => {
      const before = fetches;
      assert.equal((await inject(coverPath, '')).statusCode, 401);
      assert.equal((await inject(coverPath, otherToken)).statusCode, 404);
      assert.equal(fetches, before);
    });
    await t.test('expired sources return actionable errors without remote requests', async () => {
      await query("UPDATE video_materials SET metadata=jsonb_build_object('coverUrl',$2::text) WHERE id=$1", [material, freshUrl + '?x-expires=1']);
      const before = fetches, r = await inject(coverPath);
      assert.equal(r.statusCode, 409, r.body); assert.equal(r.json().error.code, 'COVER_SOURCE_EXPIRED');
      assert.equal(fetches, before);
    });
    await t.test('persisted cover bytes and MIME stay consistent when another cache already exists', async () => {
      const poster = randomUUID();
      objects.set('existing.png', png); storageFull = false;
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','existing.png','thumbnail','image/png',$3,'ready')", [poster, workspace, png.length]);
      await query('UPDATE video_materials SET metadata=$2::jsonb WHERE id=$1', [material, JSON.stringify({ coverAssetId: poster, coverUrl: freshUrl + '?x-expires=1' })]);
      const before = fetches;
      const r = await inject(coverPath);
      assert.equal(r.statusCode, 200); assert.deepEqual(r.rawPayload, png); assert.equal(fetches, before);
      const count = await counts(), cached = await cacheRemoteVideoCover(workspace, material, freshUrl);
      assert.equal(cached.mimeType, 'image/png'); assert.deepEqual(cached.bytes, png);
      assert.equal(await counts(), count); assert.equal(objects.size, 1);
    });
    await t.test('a refreshed URL can be persisted once after capacity is restored', async () => {
      await query('UPDATE video_materials SET metadata=$2::jsonb WHERE id=$1', [material, JSON.stringify({ coverUrl: freshUrl + '?refresh=1' })]);
      const before = await counts();
      const [first, second] = await Promise.all([inject(coverPath), inject(coverPath)]);
      for (const r of [first, second]) { assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.rawPayload, jpeg); assert.equal(r.headers['x-cover-cache'], undefined); }
      assert.equal(await counts(), before + 1);
      const metadata = (await query('SELECT metadata FROM video_materials WHERE id=$1', [material]))!.rows[0].metadata;
      assert.equal(metadata.coverCacheStatus, 'ready'); assert.ok(metadata.coverAssetId);
      const fetched = fetches;
      assert.deepEqual((await inject(coverPath)).rawPayload, jpeg); assert.equal(fetches, fetched);
    });
    await t.test('ordinary unlinked sources are unavailable and cannot plan generation', async () => {
      const batch = await call('POST', '/api/v1/fission-batches', { sourceIds: [material], requestKey: 'ordinary' });
      assert.equal(batch.items[0].source.available, false); assert.equal(batch.items[0].state, 'missing');
      assert.match(batch.items[0].readiness, /未关联商品/);
      const plan = await call('POST', '/api/v1/fission-batches/' + batch.id + '/plan', { stage: 'prepare', itemIds: [batch.items[0].id], requestKey: 'ordinary-plan' });
      assert.equal(plan.specs.length, 0); assert.match(plan.skipped[0].reason, /未关联商品/);
      assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n, 0);
    });
    await t.test('recreation keeps valid unlinked reference videos available', async () => {
      const session = await call('POST', '/api/v1/recreation-sessions', {});
      const batch = await call('POST', '/api/v1/fission-batches', { sourceIds: [material], requestKey: 'recreation', recreationSessionId: session.id });
      assert.equal(batch.items[0].source.available, true); assert.equal(batch.items[0].state, 'pending');
      assert.doesNotMatch(batch.items[0].readiness, /未关联商品/);
      const plan = await call('POST', '/api/v1/fission-batches/' + batch.id + '/plan', { stage: 'prepare', itemIds: [batch.items[0].id], requestKey: 'recreation-plan' });
      assert.equal(plan.specs.length, 2, JSON.stringify(plan.skipped));
    });
    await t.test('active products remain usable and archived products get precise readiness', async () => {
      await query("INSERT INTO products(id,workspace_id,title) VALUES($1,$2,'Fixture product')", [product, workspace]);
      await query('UPDATE video_materials SET product_id=$2 WHERE id=$1', [material, product]);
      const batch = await call('POST', '/api/v1/fission-batches', { sourceIds: [material], requestKey: 'linked', newBatch: true });
      assert.equal(batch.items[0].source.available, true);
      await query("UPDATE products SET status='archived' WHERE id=$1", [product]);
      const restored = await call('GET', '/api/v1/fission-batches/' + batch.id);
      assert.equal(restored.items[0].source.available, false); assert.match(restored.items[0].readiness, /商品已停用/);
    });
  } finally {
    Object.assign(storage, originals); globalThis.fetch = originalFetch;
    await app.close();
    if (redis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = redis;
    if (shared === undefined) delete process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID; else process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = shared;
    await dispose();
  }
});
