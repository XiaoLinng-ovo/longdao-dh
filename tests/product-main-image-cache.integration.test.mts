import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { loadFissionProductEvidence, productBrief } from '../apps/server/src/modules/fission-original.js';
import { readCachedProductMainImage } from '../apps/server/src/modules/product-main-image-cache.js';
import { billingTestDatabase } from './billing-test-database.mts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/3XcAAAAASUVORK5CYII=', 'base64');
const source = 'https://p26-item.ecombdimg.com/product.png';

test('historical product references survive sessions and repair damaged cache without crossing workspaces', {
  skip: !process.env.DATABASE_URL, timeout: 120000,
}, async t => {
  const dispose = await billingTestDatabase(), redis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const storage = getObjectStorage();
  const saved = { ensureBucket: storage.ensureBucket, putObject: storage.putObject, readObject: storage.readObject, deleteObject: storage.deleteObject };
  const objects = new Map<string, Buffer>();
  storage.ensureBucket = async () => 'fixture';
  storage.putObject = async input => {
    const bytes = Buffer.from(input.body); objects.set(input.objectKey, bytes);
    return { bucket: 'fixture', objectKey: input.objectKey, byteSize: bytes.length };
  };
  storage.readObject = async (_bucket, key) => { const bytes = objects.get(key); if (!bytes) throw new Error('missing'); return bytes; };
  storage.deleteObject = async (_bucket, key) => objects.delete(key);
  let calls = 0, fail = false;
  const download = async (_url: string) => { calls++; if (fail) throw new Error('private network detail'); return png; };
  const app = buildApp({ downloadFissionProductImage: download }); app.log.level = 'silent';
  const org = randomUUID(), workspace = randomUUID(), otherWorkspace = randomUUID(), user = randomUUID(), product = randomUUID();
  let token = '';
  const request = () => app.inject({ method: 'GET', url: `/api/v1/fission-pipeline/products/${product}/main-image`, headers: { authorization: 'Bearer ' + token } });
  const update = (fields: unknown) => query('UPDATE products SET metadata=metadata || $2::jsonb WHERE id=$1', [product, JSON.stringify(fields)]);
  const prepare = async (expectedVersion: string, session = token) => app.inject({ method: 'POST',
    url: `/api/v1/fission-pipeline/products/${product}/main-image/reference`, headers: { authorization: 'Bearer ' + session }, payload: { expectedVersion } });
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Reference cache fixture']);
    for (const id of [workspace, otherWorkspace]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, org, 'Fixture']);
    await query('INSERT INTO users(id,email,password_hash,display_name) VALUES($1,$2,$3,$4)', [user, 'reference@test.invalid', 'unused', 'Reference fixture']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, workspace]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')", [org, user]);
    await query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [product, workspace, 'Fixture', JSON.stringify({ imageUrl: source, fissionProductBrief: { name: 'Fixture', facts: ['Capacity 500ml'], appearance: 'White cup', prohibitedClaims: '', revision: randomUUID(), imageAssetIds: [] } })]);
    token = (await createSession(user, workspace)).token;

    await t.test('first read saves a private snapshot; new login and generation reuse it even if source is offline', async () => {
      const before = await productBrief(workspace, product);
      const first = await request(); assert.equal(first.statusCode, 200, first.body); assert.deepEqual(first.rawPayload, png);
      assert.equal(first.headers['cache-control'], 'private, no-store'); assert.equal(calls, 1);
      fail = true;
      token = (await createSession(user, workspace)).token;
      assert.equal((await request()).statusCode, 200);
      const evidence = await loadFissionProductEvidence(workspace, product, undefined, download);
      assert.deepEqual(evidence.images[0].bytes, png);
      assert.equal(calls, 1);
      assert.equal((await productBrief(workspace, product)).revision, before.revision);
    });
    await t.test('optimization obtains the same workspace snapshot without downloading or changing the selected reference', async () => {
      const before = await productBrief(workspace, product);
      const response = await prepare(before.mainImageVersion!); assert.equal(response.statusCode, 200, response.body);
      const snapshot = response.json().data;
      assert.ok(snapshot.assetId); assert.equal(snapshot.sourceVersion, before.mainImageVersion);
      assert.equal((await prepare(before.mainImageVersion!)).json().data.assetId, snapshot.assetId);
      const row = (await query('SELECT workspace_id,metadata FROM assets WHERE id=$1', [snapshot.assetId]))!.rows[0];
      assert.equal(row.workspace_id, workspace); assert.equal(row.metadata.kind, 'product-main-image');
      assert.equal(calls, 1); assert.deepEqual(await productBrief(workspace, product), before);
      assert.equal((await prepare(before.mainImageVersion!, 'invalid-session')).statusCode, 401);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, otherWorkspace]);
      const foreignToken = (await createSession(user, otherWorkspace)).token;
      assert.equal((await prepare(before.mainImageVersion!, foreignToken)).statusCode, 404);
      assert.equal((await prepare('a'.repeat(64))).statusCode, 409);
      assert.equal(calls, 1);
    });
    await t.test('missing and invalid cached objects are repaired from the real source', async () => {
      fail = false; objects.clear();
      assert.equal((await request()).statusCode, 200); assert.equal(calls, 2);
      for (const key of objects.keys()) objects.set(key, png.subarray(0, 16));
      assert.equal((await request()).statusCode, 200); assert.equal(calls, 3);
    });
    await t.test('source changes invalidate cache; failed reload does not poison the next attempt', async () => {
      await update({ imageUrl: source + '?v=2' }); fail = true;
      const response = await request(); assert.equal(response.statusCode, 503);
      assert.equal(response.json().error.code, 'PRODUCT_MAIN_IMAGE_FETCH_FAILED');
      assert.ok(!response.body.includes('private network detail'));
      fail = false;
      assert.equal((await request()).statusCode, 200); assert.equal(calls, 5);
    });
    await t.test('concurrent reads share one download', async () => {
      await update({ imageUrl: source + '?v=3' });
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; }); let downloads = 0;
      const fetchImage = async () => { downloads++; await gate; return png; };
      const results = [readCachedProductMainImage(workspace, product, fetchImage), readCachedProductMainImage(workspace, product, fetchImage)];
      while (!downloads) await new Promise(resolve => setTimeout(resolve, 5));
      await new Promise(resolve => setTimeout(resolve, 20)); release();
      await Promise.all(results); assert.equal(downloads, 1);
    });
    await t.test('another workspace cannot read the product or inject its cached asset', async () => {
      await assert.rejects(readCachedProductMainImage(otherWorkspace, product, download), { code: 'PRODUCT_NOT_FOUND' });
      const foreign = randomUUID();
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture','foreign','image','image/png',1,'ready','{}')", [foreign, otherWorkspace]);
      const metadata = (await query('SELECT metadata FROM products WHERE id=$1', [product]))!.rows[0].metadata;
      await update({ mainImageCache: { ...metadata.mainImageCache, assetId: foreign } });
      const before = calls; assert.equal((await request()).statusCode, 200); assert.equal(calls, before + 1);
    });
    await t.test('uploaded images remain preferred over the default product image', async () => {
      const image = randomUUID(); objects.set('upload', png);
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','upload','image','image/png',$3,'ready')", [image, workspace, png.length]);
      await update({ fissionProductBrief: { name: 'Fixture', facts: ['Capacity 500ml'], appearance: 'White cup', prohibitedClaims: '', revision: randomUUID(), imageAssetIds: [image] } });
      const before = calls; await loadFissionProductEvidence(workspace, product, undefined, download); assert.equal(calls, before);
    });
    await t.test('a source changed during download is not published and its object is cleaned up', async () => {
      await update({ imageUrl: source + '?v=4' }); const before = objects.size;
      await assert.rejects(readCachedProductMainImage(workspace, product, async () => {
        await update({ imageUrl: source + '?v=5' }); return png;
      }), { code: 'PRODUCT_MAIN_IMAGE_CHANGED' });
      assert.equal(objects.size, before);
    });
    await t.test('storage failures do not block verified previews or pretend persistence succeeded', async () => {
      storage.ensureBucket = async () => { throw new Error('private storage detail'); };
      const transient = await request(); assert.equal(transient.statusCode, 200); assert.deepEqual(transient.rawPayload, png);
      assert.equal(transient.headers['x-reference-cache'], 'source-only');
      assert.equal(transient.headers['x-reference-cache-warning'], 'PRODUCT_MAIN_IMAGE_CACHE_UNAVAILABLE');
      const version = (await productBrief(workspace, product)).mainImageVersion!;
      const blocked = await prepare(version); assert.equal(blocked.statusCode, 503, blocked.body);
      assert.equal(blocked.json().error.code, 'PRODUCT_MAIN_IMAGE_CACHE_UNAVAILABLE');
      storage.ensureBucket = async () => { throw Object.assign(new Error('full'), { code: 'XMinioStorageFull' }); };
      const full = await request(); assert.equal(full.statusCode, 200); assert.equal(full.headers['x-reference-cache-warning'], 'STORAGE_CAPACITY_EXCEEDED');
      const noSpace = await prepare(version); assert.equal(noSpace.statusCode, 503, noSpace.body); assert.equal(noSpace.json().error.code, 'STORAGE_CAPACITY_EXCEEDED');
      storage.ensureBucket = async () => 'fixture';
      const repaired = await request(); assert.equal(repaired.statusCode, 200); assert.equal(repaired.headers['x-reference-cache'], 'stored');
    });
    await t.test('changed sources and failed downloads never return a misleading optimization resource', async () => {
      await update({ imageUrl: source + '?v=6' });
      const version = (await productBrief(workspace, product)).mainImageVersion!;
      fail = true;
      const unavailable = await prepare(version); assert.equal(unavailable.statusCode, 503);
      assert.equal(unavailable.json().error.code, 'PRODUCT_MAIN_IMAGE_FETCH_FAILED');
      fail = false;
      await update({ imageUrl: source + '?v=7' });
      const changed = await prepare(version); assert.equal(changed.statusCode, 409);
      assert.equal(changed.json().error.code, 'PRODUCT_MAIN_IMAGE_CHANGED');
    });
  } finally {
    await app.close(); Object.assign(storage, saved);
    if (redis !== undefined) process.env.REDIS_URL = redis;
    await dispose();
  }
});
