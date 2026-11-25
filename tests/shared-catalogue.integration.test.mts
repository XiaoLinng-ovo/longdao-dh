import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { S3CompatibleStorage, getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { searchImportedProducts, importedCategories, importedFilterOptions, importedCount } from '../apps/server/src/modules/product-selection/providers/imported-product-store.js';
import { resolveSharedVideo } from '../apps/server/src/modules/product-selection/shared-catalogue.js';
import { createDownloadBatch, readExistingSource, type DownloadJob } from '../apps/server/src/modules/video-download-service.js';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

test('new accounts can use the public uploaded catalogue without crossing private workspace boundaries', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const restoreVerificationSecret = useTestEmailVerificationSecret();
  const previousShared = process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
  const previousRedis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const sharedWorkspaceId = randomUUID(), privateWorkspaceId = randomUUID(), organizationId = randomUUID();
  process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = sharedWorkspaceId;
  const app = buildApp(); app.log.level = 'silent';
  const storage = getObjectStorage();
  const originals = { isConfigured: storage.isConfigured, checkObject: storage.checkObject, headObject: storage.headObject, createDownloadUrl: storage.createDownloadUrl, readObject: storage.readObject };
  const bytes = Buffer.from('authorized public fixture');
  storage.isConfigured = () => true;
  storage.checkObject = async () => true;
  storage.headObject = async () => true;
  storage.createDownloadUrl = async (_bucket, key) => ({ url: 'https://storage.invalid/' + key, expiresAt: new Date(Date.now() + 3600000).toISOString() });
  storage.readObject = async () => bytes;
  let token = '', workspaceId = '', userId = '';
  const publicProductId = randomUUID(), publicVideoId = randomUUID(), privateVideoId = randomUUID();
  const publicAssetId = randomUUID(), privateAssetId = randomUUID(), coverAssetId = randomUUID(), publisherImageId = randomUUID();
  const publisherBrief = { name: 'Publisher private draft', facts: ['Publisher private fact'], imageAssetIds: [publisherImageId], revision: randomUUID() };
  async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, expected = 200) {
    const response = await app.inject({ method, url, headers: token ? { authorization: 'Bearer ' + token } : {}, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, expected, response.body);
    return response.json().data;
  }
  const filters = () => ({ workspaceId, page: 1, pageSize: 20 });
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Public catalogue test']);
    for (const id of [sharedWorkspaceId, privateWorkspaceId]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, organizationId, 'Catalogue source']);
    for (const [id, scope, external, title] of [[publicProductId, sharedWorkspaceId, 'public-product', 'Public uploaded product'], [randomUUID(), privateWorkspaceId, 'private-product', 'Private product']]) {
      await query(`INSERT INTO products(id,workspace_id,external_platform,external_id,title,category_path,metadata) VALUES($1,$2,'doubao_search',$3,$4,ARRAY['Public category'],$5::jsonb)`, [id, scope, external, title, JSON.stringify({ importedFrom: 'final_products.json', price: 25 })]);
    }
    for (const [id, mime] of [[publicAssetId, 'video/mp4'], [privateAssetId, 'video/mp4'], [coverAssetId, 'image/jpeg']]) {
      await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'test',$3,$4,$5,32,'ready')`, [id, sharedWorkspaceId, id, mime.startsWith('image') ? 'thumbnail' : 'video', mime]);
    }
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'test',$1::uuid::text,'image','image/png',32,'ready')`, [publisherImageId, sharedWorkspaceId]);
    await query(`UPDATE products SET metadata=metadata || $2::jsonb WHERE id=$1`, [publicProductId, JSON.stringify({ imageUrl: 'https://images.example.test/product.png', fissionProductBrief: publisherBrief })]);
    await query(`INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title,metadata) VALUES($1,$2,$3,$4,'Public uploaded video',$5::jsonb)`, [publicVideoId, sharedWorkspaceId, publicProductId, publicAssetId, JSON.stringify({ collectionFormat: 'buyin-creator-v1', originalSourceId: 'shared-alias', originalSourceUrl: 'https://www.douyin.com/video/1234567890123456', coverAssetId })]);
    // A newer private video deliberately collides with the public alias.
    await query(`INSERT INTO video_materials(id,workspace_id,asset_id,title,metadata,created_at) VALUES($1,$2,$3,'Private upload',$4::jsonb,now()+interval '1 second')`, [privateVideoId, sharedWorkspaceId, privateAssetId, JSON.stringify({ originalSourceId: 'shared-alias' })]);
    const email = 'public-catalogue@test.invalid';
    const verificationCode = await createRegistrationVerificationCode(email);
    const registration = await call('POST', '/api/auth/register', { email, password: 'test-password', verificationCode });
    workspaceId = registration.workspaceId; userId = registration.user.id;
    token = (await createSession(userId, workspaceId)).token;
    assert.notEqual(workspaceId, sharedWorkspaceId);
    let localProductId = '';
    await t.test('products, categories and counts are visible without personal provider credentials', async () => {
      const products = await call('GET', '/api/v1/product-selection/products?source=doubao_search');
      assert.equal(products.total, 1);
      assert.equal(products.items[0].title, 'Public uploaded product');
      assert.equal(products.items[0].workspaceId, workspaceId);
      assert.equal(products.items[0].metadata.fissionProductBrief, undefined);
      localProductId = products.items[0].id;
      assert.notEqual(localProductId, publicProductId);
      assert.equal(products.materializationStatus, 'completed');
      const brief = await call('GET', '/api/v1/fission-pipeline/products/' + localProductId);
      assert.deepEqual(brief.imageAssetIds, []);
      assert.equal(brief.hasMainImage, true);
      assert.deepEqual(brief.facts, []);
      await call('GET', '/api/v1/assets/' + publisherImageId + '/content', undefined, 404);
      assert.equal((await importedCategories(workspaceId))?.[0]?.name, 'Public category');
      assert.equal((await importedFilterOptions(workspaceId))?.industries[0]?.count, 1);
      assert.equal((await importedCount(workspaceId)).itemCount, 1);
      const status = await call('GET', '/api/v1/product-selection/sync/status?source=doubao_search');
      assert.ok(status);
      const memberships = await query('SELECT role FROM memberships WHERE user_id=$1', [userId]);
      assert.deepEqual(memberships!.rows.map(row => row.role), ['brand_operator']);
    });
    await t.test('empty reasons distinguish unmatched filters, missing modes and missing periods', async () => {
      assert.equal((await searchImportedProducts({ ...filters(), keyword: 'no-such-product' }))?.emptyReason, 'no_match');
      assert.equal((await searchImportedProducts({ ...filters(), selectionMode: 'merchant' }))?.emptyReason, 'mode_unavailable');
      await query("UPDATE products SET metadata=metadata || $2::jsonb WHERE id=$1", [publicProductId, JSON.stringify({ collectionFormat: 'buyin-csv-v1', dataPeriod: '近7天' })]);
      assert.equal((await searchImportedProducts({ ...filters(), period: '30d' }))?.emptyReason, 'period_unavailable');
      await query("UPDATE products SET metadata=metadata - 'collectionFormat' - 'dataPeriod' WHERE id=$1", [publicProductId]);
      assert.equal((await searchImportedProducts(filters()))?.emptyReason, undefined);
    });
    await t.test('repairs inherited references and preserves local reference images on catalogue refresh', async () => {
      const localImageId = randomUUID();
      await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'test',$1::uuid::text,'image','image/png',32,'ready')`, [localImageId, workspaceId]);
      const migration = await readFile(new URL('../apps/server/migrations/postgres/0066_shared_catalogue_reference_images.sql', import.meta.url), 'utf8');
      const path = '/api/v1/fission-pipeline/products/' + localProductId;
      const setBrief = (id: string, brief: Record<string, unknown>) => query(
        `UPDATE products SET metadata=jsonb_set(metadata,'{fissionProductBrief}',$2::jsonb) WHERE id=$1`, [id, JSON.stringify(brief)]);
      await setBrief(localProductId, publisherBrief);
      await query(migration);
      const repaired = await call('GET', path);
      assert.deepEqual(repaired.imageAssetIds, []);
      assert.equal(repaired.hasMainImage, true);
      assert.equal(repaired.revision, undefined);
      assert.deepEqual(repaired.facts, []);

      const localBrief = { name: 'Local name', facts: ['Local fact'], imageAssetIds: [publisherImageId, localImageId], revision: randomUUID() };
      await setBrief(localProductId, localBrief);
      await query(migration);
      await query(`UPDATE products SET metadata=metadata || $2::jsonb WHERE id=$1`, [publicProductId, JSON.stringify({
        collectionFormat: 'buyin-csv-v1', dataPeriod: '\u8fd130\u5929', csvPeriods: { '\u8fd130\u5929': { title: 'Public uploaded product', metadata: { fissionProductBrief: publisherBrief } } },
      })]);
      const products = await call('GET', '/api/v1/product-selection/products?source=doubao_search&period=30d');
      assert.equal(products.items[0].id, localProductId);
      assert.ok(!JSON.stringify(products.items[0].metadata).includes(publisherImageId));
      const retained = await call('GET', path);
      assert.deepEqual(retained.imageAssetIds, [localImageId]);
      assert.deepEqual(retained.facts, localBrief.facts);
      assert.equal(retained.revision, undefined);
      const publisher = (await query(`SELECT metadata->'fissionProductBrief' AS brief FROM products WHERE id=$1`, [publicProductId]))!.rows[0];
      assert.deepEqual(publisher.brief, publisherBrief);
      await query(`UPDATE products SET metadata=metadata - 'collectionFormat' - 'dataPeriod' - 'csvPeriods' WHERE id=$1`, [publicProductId]);
    });
    await t.test('failed uploads never register ready assets and outages are not reported as missing files', async () => {
      const prototype = S3CompatibleStorage.prototype;
      const originalCheck = prototype.checkObject, originalPut = prototype.putObject;
      const body = { bucket: new S3CompatibleStorage().defaultBucket, objectKey: workspaceId + '/uploads/failed.mp4', assetType: 'video', mimeType: 'video/mp4', byteSize: 12 };
      const count = async () => Number((await query('SELECT count(*) FROM assets WHERE workspace_id=$1', [workspaceId]))!.rows[0].count);
      const before = await count();
      try {
        prototype.checkObject = async () => false;
        await call('POST', '/api/v1/assets', body, 409);
        assert.equal(await count(), before);
        prototype.checkObject = async () => { throw { code: 'XMinioStorageFull' }; };
        const registration = await app.inject({ method: 'POST', url: '/api/v1/assets', headers: { authorization: 'Bearer ' + token }, payload: body });
        assert.equal(registration.statusCode, 503);
        assert.equal(registration.json().error.code, 'STORAGE_CAPACITY_EXCEEDED');
        assert.equal(await count(), before);
        prototype.putObject = async () => { throw { code: 'XMinioStorageFull' }; };
        const image = await app.inject({ method: 'POST', url: '/api/v1/assets/images', headers: { authorization: 'Bearer ' + token, 'content-type': 'image/png' }, payload: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB', 'base64') });
        assert.equal(image.statusCode, 503);
        assert.equal(image.json().error.code, 'STORAGE_CAPACITY_EXCEEDED');
        assert.equal(await count(), before);
      } finally { prototype.checkObject = originalCheck; prototype.putObject = originalPut; }
    });
    await t.test('public videos map to local products and preview only the authorized exact material', async () => {
      const list = await call('GET', '/api/v1/video-materials?productIds=' + localProductId);
      assert.equal(list.total, 1);
      assert.equal(list.items[0].id, publicVideoId);
      assert.equal(list.items[0].productId, localProductId);
      assert.equal(list.items[0].assetId, null, 'Foreign asset IDs must not be generation inputs');
      assert.equal(list.items[0].metadata.downloadStatus, 'downloaded');
      assert.equal(list.items[0].ingestState, 'shared_preview');
      assert.ok(list.items[0].previewUrl);
      const preview = await call('POST', '/api/v1/video-materials/preview', { sourceId: 'shared-alias' });
      assert.equal(preview.materialId, publicVideoId);
      assert.equal(preview.previewUrl, '/api/v1/video-materials/' + publicVideoId + '/media');
      const cover = await app.inject({ method: 'GET', url: '/api/v1/video-materials/shared-alias/cover', headers: { authorization: 'Bearer ' + token } });
      assert.equal(cover.statusCode, 200);
      assert.deepEqual(cover.rawPayload, bytes);
      assert.equal(cover.headers['content-type'], 'image/jpeg');
      assert.equal(cover.headers['x-content-type-options'], 'nosniff');
      assert.equal(cover.headers.location, undefined, 'The browser must not need direct access to a private storage endpoint');
      const cookieCover = await app.inject({ method: 'GET', url: list.items[0].coverUrl, headers: { cookie: 'ld_session=' + token } });
      assert.equal(cookieCover.statusCode, 200, 'Image requests use the new account session cookie, not a bearer header');
      assert.deepEqual(cookieCover.rawPayload, bytes);
      assert.equal(cookieCover.headers['cache-control'], 'private, no-store');
      assert.equal((await app.inject({ method: 'GET', url: list.items[0].coverUrl })).statusCode, 401);
      assert.equal((await app.inject({ method: 'GET', url: '/api/v1/video-materials/' + privateVideoId + '/cover', headers: { cookie: 'ld_session=' + token } })).statusCode, 404);
      assert.equal(await resolveSharedVideo(workspaceId, privateVideoId), undefined);
      assert.equal(await call('POST', '/api/v1/video-materials/preview', { sourceId: privateVideoId }), null);
      await call('POST', '/api/v1/video-materials/' + publicVideoId + '/enrich', { copyrightStatus: 'safe' }, 404);
      assert.equal((await query('SELECT metadata->>\'copyrightStatus\' AS status FROM video_materials WHERE id=$1', [publicVideoId]))!.rows[0].status, null, 'Shared catalogue readers must not modify the publisher material');
    });
    await t.test('new workspaces inherit the publisher legacy policy without changing their own settings', async () => {
      assert.equal((await call('GET', '/api/v1/video-materials')).includeLegacyCatalogue, true);
      await query(`INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'data-sources','{"legacyVideoCatalogueEnabled":false}'::jsonb)`, [sharedWorkspaceId]);
      assert.equal((await call('GET', '/api/v1/video-materials')).includeLegacyCatalogue, false);
      assert.equal((await query("SELECT 1 FROM workspace_settings WHERE workspace_id=$1 AND section='data-sources'", [workspaceId]))!.rowCount, 0);
      await query(`INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'data-sources','{"legacyVideoCatalogueEnabled":true}'::jsonb)`, [workspaceId]);
      assert.equal((await call('GET', '/api/v1/video-materials')).includeLegacyCatalogue, false, 'A reader must not reintroduce a retired global catalogue');
      process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = '';
      assert.equal((await call('GET', '/api/v1/video-materials')).includeLegacyCatalogue, true, 'A disabled publisher does not control an unrelated workspace');
      process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = sharedWorkspaceId;
      await query("DELETE FROM workspace_settings WHERE workspace_id=$1 AND section='data-sources'", [workspaceId]);
    });
    await t.test('favorites persist idempotently and are isolated by user and workspace', async () => {
      assert.deepEqual(await call('GET', '/api/v1/video-favorites'), []);
      const path = '/api/v1/video-favorites/' + publicVideoId;
      await call('PUT', path); await call('PUT', path);
      assert.deepEqual(await call('GET', '/api/v1/video-favorites'), [publicVideoId]);
      await call('PUT', '/api/v1/video-favorites/' + privateVideoId, undefined, 404);
      assert.equal((await app.inject({ method: 'GET', url: '/api/v1/video-favorites' })).statusCode, 401);
      const otherEmail = 'favorite-isolation@test.invalid';
      const other = await call('POST', '/api/auth/register', { email: otherEmail, password: 'test-password', verificationCode: await createRegistrationVerificationCode(otherEmail) });
      const originalToken = token;
      try {
        token = (await createSession(other.user.id, other.workspaceId)).token;
        assert.deepEqual(await call('GET', '/api/v1/video-favorites'), []);
        await call('DELETE', path);
        await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [other.user.id, workspaceId]);
        token = (await createSession(other.user.id, workspaceId)).token;
        assert.deepEqual(await call('GET', '/api/v1/video-favorites'), []);
        await call('PUT', path);
      } finally { token = originalToken; }
      assert.deepEqual(await call('GET', '/api/v1/video-favorites'), [publicVideoId]);
      process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = '';
      assert.deepEqual(await call('GET', '/api/v1/video-favorites'), []);
      process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = sharedWorkspaceId;
      await call('DELETE', path); await call('DELETE', path);
      assert.deepEqual(await call('GET', '/api/v1/video-favorites'), []);
    });
    await t.test('stored covers survive a transient list storage outage and cover errors are bounded', async () => {
      storage.headObject = async () => false;
      const list = await call('GET', '/api/v1/video-materials');
      assert.equal(list.items[0].coverUrl, '/api/v1/video-materials/' + publicVideoId + '/cover');
      storage.headObject = async () => true;
      storage.checkObject = async () => false;
      assert.equal((await app.inject({ method: 'GET', url: list.items[0].coverUrl, headers: { cookie: 'ld_session=' + token } })).statusCode, 404);
      storage.checkObject = async () => { throw new Error('Temporary storage outage'); };
      assert.equal((await app.inject({ method: 'GET', url: list.items[0].coverUrl, headers: { cookie: 'ld_session=' + token } })).statusCode, 503);
      storage.checkObject = async () => true;
      await query('UPDATE assets SET byte_size=8388609 WHERE id=$1', [coverAssetId]);
      assert.equal((await app.inject({ method: 'GET', url: list.items[0].coverUrl, headers: { cookie: 'ld_session=' + token } })).statusCode, 404);
      await query('UPDATE assets SET byte_size=32 WHERE id=$1', [coverAssetId]);
    });
    let job: DownloadJob;
    await t.test('downloads associate validated public sources with workspace records, never arbitrary assets', async () => {
      await query(`UPDATE video_materials SET metadata=metadata || '{"mediaValidated":true}'::jsonb WHERE id=$1`, [publicVideoId]);
      const batchId = await createDownloadBatch(workspaceId, userId, randomUUID(), [publicVideoId], [localProductId], randomUUID());
      const stored = (await query('SELECT source_metadata AS metadata,product_id AS "productId" FROM video_download_jobs WHERE batch_id=$1', [batchId]))!.rows[0];
      assert.equal(stored.productId, localProductId);
      assert.equal(stored.metadata.sharedMaterialId, publicVideoId);
      job = { workspaceId, productId: localProductId, sourceId: publicVideoId, sourceMetadata: stored.metadata } as DownloadJob;
      assert.deepEqual(await readExistingSource(job), bytes);
      await assert.rejects(readExistingSource({ ...job, sourceMetadata: { ...job.sourceMetadata, assetId: privateAssetId } }), /未获授权/);
      await assert.rejects(createDownloadBatch(workspaceId, userId, randomUUID(), [privateVideoId], [localProductId], randomUUID()), /唯一关联/);
      await query(`UPDATE video_materials SET metadata=metadata || jsonb_build_object('archivedAt',now()) WHERE workspace_id=$1 AND metadata->>'storageReuse'='shared_reference'`, [workspaceId]);
    });
    await t.test('source updates refresh, source archival and disabling sharing hide materialized mirrors', async () => {
      await query('UPDATE products SET title=$2 WHERE id=$1', [publicProductId, 'Updated uploaded product']);
      assert.equal((await searchImportedProducts(filters()))?.items[0].title, 'Updated uploaded product');
      await query("UPDATE products SET status='archived' WHERE id=$1", [publicProductId]);
      assert.equal(await searchImportedProducts(filters()), null);
      assert.equal((await call('GET', '/api/v1/video-materials')).total, 0);
      await assert.rejects(readExistingSource(job), /下架/);
      assert.equal((await app.inject({ method: 'GET', url: '/api/v1/video-materials/' + publicVideoId + '/cover', headers: { cookie: 'ld_session=' + token } })).statusCode, 404);
      await query("UPDATE products SET status='active' WHERE id=$1", [publicProductId]);
      process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = '';
      assert.equal(await searchImportedProducts(filters()), null);
      assert.equal((await call('GET', '/api/v1/video-materials')).total, 0);
      process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = sharedWorkspaceId;
    });
    await t.test('reset keeps the catalogue empty and prevents previews until fresh local imports', async () => {
      await query(`INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'data-sources',$2::jsonb) ON CONFLICT(workspace_id,section) DO UPDATE SET values=EXCLUDED.values`, [workspaceId, JSON.stringify({ selectionCollectionResetAt: new Date().toISOString(), legacyVideoCatalogueEnabled: false })]);
      assert.equal((await searchImportedProducts(filters()))?.total, 0);
      assert.equal((await searchImportedProducts(filters()))?.emptyReason, 'no_data');
      assert.deepEqual(await importedCategories(workspaceId), []);
      assert.equal((await call('GET', '/api/v1/video-materials')).total, 0);
      assert.equal(await call('POST', '/api/v1/video-materials/preview', { sourceId: publicVideoId }), null);
      await query(`INSERT INTO products(workspace_id,external_platform,external_id,title,metadata) VALUES($1,'doubao_search','new-local','Fresh local upload',$2::jsonb)`, [workspaceId, JSON.stringify({ importedFrom: 'final_products.json' })]);
      assert.equal((await searchImportedProducts(filters()))?.total, 1);
    });
  } finally {
    Object.assign(storage, originals);
    restoreVerificationSecret();
    if (previousShared === undefined) delete process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID; else process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = previousShared;
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
    await app.close(); await dispose();
  }
});
