import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { sharedCatalogueWorkspaceId } from '../apps/server/src/modules/product-selection/shared-catalogue.js';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

// Opt-in: reads one existing poster but writes fixtures only to a disposable database.
test('a newly registered cookie session can read a real uploaded catalogue poster', {
  skip: process.env.VERIFY_REAL_CATALOGUE_COVERS !== '1', timeout: 120000,
}, async () => {
  const storage = getObjectStorage();
  assert.ok(storage.isConfigured());
  const source = new pg.Client({ connectionString: process.env.DATABASE_URL, options: '-c search_path=commerce,public' });
  await source.connect();
  let sample: { bucket: string; objectKey: string; mimeType: string; byteSize: string; title: string };
  try {
    const result = await source.query(`SELECT a.bucket, a.object_key AS "objectKey", a.mime_type AS "mimeType", a.byte_size AS "byteSize", v.title
      FROM video_materials v JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
      JOIN assets a ON a.id::text=v.metadata->>'coverAssetId' AND a.workspace_id=v.workspace_id
      WHERE v.workspace_id=$1 AND p.status='active' AND v.metadata->>'archivedAt' IS NULL
        AND v.metadata->>'collectionFormat' IN ('buyin-csv-v1','buyin-creator-v1')
        AND a.status='ready' AND a.deleted_at IS NULL AND a.byte_size BETWEEN 1 AND 8388608
        AND a.mime_type IN ('image/jpeg','image/png','image/webp')
      ORDER BY a.byte_size, v.id LIMIT 1`, [sharedCatalogueWorkspaceId()]);
    assert.equal(result.rowCount, 1, 'A real persisted catalogue cover is required');
    sample = result.rows[0];
  } finally { await source.end(); }
  const expected = await storage.readObject(sample!.bucket, sample!.objectKey, 8 * 1024 * 1024);
  assert.equal(expected.length, Number(sample!.byteSize));
  const dispose = await billingTestDatabase();
  const restoreVerificationSecret = useTestEmailVerificationSecret();
  const previousShared = process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
  const previousRedis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const publisher = randomUUID(), product = randomUUID(), material = randomUUID(), cover = randomUUID();
  process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = publisher;
  const app = buildApp(); app.log.level = 'silent';
  try {
    const organization = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organization, 'Real cover regression']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [publisher, organization, 'Read-only catalogue fixture']);
    await query(`INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'data-sources','{"legacyVideoCatalogueEnabled":false}'::jsonb)`, [publisher]);
    await query(`INSERT INTO products(id,workspace_id,external_platform,external_id,title,metadata)
      VALUES($1,$2,'doubao_search','real-cover-fixture','Real cover product','{"collectionFormat":"buyin-csv-v1"}'::jsonb)`, [product, publisher]);
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
      VALUES($1,$2,$3,$4,'thumbnail',$5,$6,'ready')`, [cover, publisher, sample!.bucket, sample!.objectKey, sample!.mimeType, sample!.byteSize]);
    await query(`INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,metadata) VALUES($1,$2,$3,$4,'pending',$5::jsonb)`,
      [material, publisher, product, sample!.title, JSON.stringify({ collectionFormat: 'buyin-csv-v1', coverAssetId: cover, downloadStatus: 'link_only', sourceUrl: 'https://www.douyin.com/video/real-cover-fixture' })]);
    const email = 'real-cover@test.invalid';
    const verificationCode = await createRegistrationVerificationCode(email);
    const registration = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password: 'regression-password', verificationCode } });
    assert.equal(registration.statusCode, 200, registration.body);
    assert.equal(registration.json().data.user.role, 'brand_operator');
    const cookies = registration.cookies.map(cookie => cookie.name + '=' + cookie.value).join('; ');
    assert.ok(cookies.includes('ld_session='));
    const response = await app.inject({ method: 'GET', url: '/api/v1/video-materials', headers: { cookie: cookies } });
    assert.equal(response.statusCode, 200, response.body);
    const list = response.json().data;
    assert.equal(list.total, 1);
    assert.equal(list.includeLegacyCatalogue, false);
    const poster = await app.inject({ method: 'GET', url: list.items[0].coverUrl, headers: { cookie: cookies } });
    assert.equal(poster.statusCode, 200, poster.body);
    assert.equal(poster.headers['content-type'], sample!.mimeType);
    assert.deepEqual(poster.rawPayload, expected, 'The new account must receive the original uploaded image bytes');
    assert.equal(poster.headers.location, undefined);
  } finally {
    await app.close(); await dispose();
    restoreVerificationSecret();
    if (previousShared === undefined) delete process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID; else process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = previousShared;
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
  }
});
