import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { archiveAsset, archiveCompletedGeneration } from '../apps/server/src/modules/resource-center-service.ts';

test('release canary: real local storage through upload, archive, preview, range, download and personal management', { timeout: 120000 }, async t => {
  assert.ok(process.env.DATABASE_URL && process.env.STORAGE_ENDPOINT && process.env.STORAGE_ACCESS_KEY && process.env.STORAGE_SECRET_KEY,
    'Configured local dependencies required; release acceptance must not silently skip');
  for (const url of [process.env.DATABASE_URL!, process.env.STORAGE_ENDPOINT!]) assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname), 'Canary is restricted to local dependencies');
  const autoStart = process.env.LOCAL_STORAGE_AUTO_START;
  process.env.LOCAL_STORAGE_AUTO_START = 'false';
  const { buildApp } = await import('../apps/server/src/app.ts');
  const dispose = await billingTestDatabase();
  const app = buildApp(); app.log.level = 'silent';
  const s3 = new S3Client({ endpoint: process.env.STORAGE_ENDPOINT, region: process.env.STORAGE_REGION ?? 'us-east-1',
    forcePathStyle: process.env.STORAGE_PROVIDER === 'minio', maxAttempts: 1,
    credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY!, secretAccessKey: process.env.STORAGE_SECRET_KEY! } });
  const org = randomUUID(), ws = randomUUID(), foreign = randomUUID(), owner = randomUUID(), peer = randomUUID();
  const bucket = process.env.STORAGE_BUCKET ?? 'longdao-assets';
  let headers: { authorization: string }, foreignHeaders: { authorization: string };
  const api = async (method: string, url: string, payload?: unknown, status = 200) => {
    const response = await app.inject({ method: method as 'GET', url, headers: { ...headers, 'content-type': 'application/json' }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
    assert.equal(response.statusCode, status, response.body); return response.json().data;
  };
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Release canary']);
    for (const id of [ws, foreign]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, org, 'Release canary']);
    for (const id of [owner, peer]) {
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@release.invalid', 'Release canary']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [id, ws]);
    }
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [owner, foreign]);
    headers = { authorization: 'Bearer ' + (await createSession(owner, ws)).token };
    foreignHeaders = { authorization: 'Bearer ' + (await createSession(owner, foreign)).token };
    const imageBytes = await readFile(new URL('../demo/assets/covers/skincare1.jpg', import.meta.url));
    let image: { id: string; resourceCenter: { saved: boolean; itemId: string } };
    await t.test('authenticated image upload persists real bytes and returns an archive receipt', async () => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/assets/images', headers: { ...headers, 'content-type': 'image/jpeg' }, payload: imageBytes });
      assert.equal(response.statusCode, 201, response.body); image = response.json().data;
      assert.equal(image.resourceCenter.saved, true);
      const preview = await app.inject({ method: 'GET', url: '/api/v1/assets/' + image.id + '/content', headers });
      assert.equal(preview.statusCode, 200); assert.deepEqual(preview.rawPayload, imageBytes);
    });
    assert.ok(image!, 'Real storage image upload failed; downstream checks stopped');
    const videoBytes = await readFile(new URL('../demo/assets/videos/coffee-1.mp4', import.meta.url));
    let video: { id: string; resourceCenter: { itemId: string } };
    await t.test('signed video PUT, registration, ranged preview and signed download use real storage', async () => {
      const signed = await api('POST', '/api/v1/assets/upload-url', { assetType: 'video', mimeType: 'video/mp4', objectKey: 'release-canary/video.mp4' });
      const put = await fetch(signed.url, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: videoBytes, signal: AbortSignal.timeout(15000) });
      assert.ok(put.ok, 'Signed storage PUT failed');
      video = await api('POST', '/api/v1/assets', { storageProvider: process.env.STORAGE_PROVIDER, bucket: signed.bucket,
        objectKey: signed.objectKey, assetType: 'video', mimeType: 'video/mp4', byteSize: videoBytes.length }, 201);
      const range = await app.inject({ method: 'GET', url: '/api/v1/assets/' + video.id + '/content', headers: { ...headers, range: 'bytes=0-127' } });
      assert.equal(range.statusCode, 206); assert.deepEqual(range.rawPayload, videoBytes.subarray(0, 128));
      const download = await api('GET', '/api/v1/assets/' + video.id + '/download-url');
      const response = await fetch(download.url, { signal: AbortSignal.timeout(15000) }); assert.ok(response.ok);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), videoBytes);
    });
    assert.ok(video!, 'Real storage video upload failed; downstream checks stopped');
    await t.test('snapshot reuses the frozen file and final-video indexing is idempotent without provider calls or charges', async () => {
      const snapshot = randomUUID();
      await query("INSERT INTO selection_snapshots(id,workspace_id,created_by,name,product_ids,filters) VALUES($1,$2,$3,'Release frozen snapshot','{}','{}')", [snapshot, ws, owner]);
      await query("INSERT INTO selection_snapshot_items(snapshot_id,source_slot,product_snapshot,image_asset_id,archive_status) VALUES($1,'frozen-main',$2,$3,'ready')", [snapshot, JSON.stringify({ title: 'Frozen at save time' }), image.id]);
      await withTransaction(client => archiveAsset(client, { workspaceId: ws, userId: owner, type: 'snapshot', sourceId: snapshot, slot: 'frozen-main' }, image.id));
      const task = randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key,output_asset_id) VALUES($1::uuid,$2,$3,'product-video','succeeded',$1::text,$4)", [task, ws, owner, video.id]);
      await withTransaction(client => archiveCompletedGeneration(client, ws, task));
      const before = (await query('SELECT count(*)::int AS n FROM resource_item_sources'))!.rows[0].n;
      await withTransaction(client => archiveCompletedGeneration(client, ws, task));
      assert.equal((await query('SELECT count(*)::int AS n FROM resource_item_sources'))!.rows[0].n, before);
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n, 0);
      const pictures = await api('GET', '/api/v1/resource-center/items?category=image');
      assert.equal(pictures.items.length, 1); assert.ok(pictures.items[0].sources.some((source: { type: string }) => source.type === 'snapshot'));
      const generated = await api('GET', '/api/v1/resource-center/items?category=ai-video'); assert.equal(generated.items[0].assetId, video.id);
    });
    await t.test('personal rename/hide/restore keeps stored bytes and does not expose personal resources to peers', async () => {
      await api('PATCH', '/api/v1/resource-center/items/' + image.resourceCenter.itemId, { title: 'Release personal name' });
      await api('POST', '/api/v1/resource-center/manage', { ids: [image.resourceCenter.itemId], action: 'hide' });
      assert.equal((await api('GET', '/api/v1/resource-center/items?category=image')).items.length, 0);
      const stillThere = await app.inject({ method: 'GET', url: '/api/v1/assets/' + image.id + '/content', headers });
      assert.equal(stillThere.statusCode, 200); assert.deepEqual(stillThere.rawPayload, imageBytes);
      await api('POST', '/api/v1/resource-center/manage', { ids: [image.resourceCenter.itemId], action: 'restore' });
      assert.equal((await api('GET', '/api/v1/resource-center/items?category=image')).items[0].title, 'Release personal name');
      const token = (await createSession(peer, ws)).token;
      const response = await app.inject({ method: 'GET', url: '/api/v1/resource-center/items', headers: { authorization: 'Bearer ' + token } });
      assert.equal(response.statusCode, 200); assert.equal(response.json().data.items.length, 0);
      assert.equal((await app.inject({ method: 'GET', url: '/api/v1/assets/' + image.id + '/content', headers: foreignHeaders })).statusCode, 404);
      assert.equal((await app.inject({ method: 'GET', url: '/api/v1/assets/' + image.id + '/content' })).statusCode, 401);
    });
  } finally {
    // Only the UUID namespace created by this canary may be removed; never touch business prefixes.
    const prefix = ws + '/';
    try {
      let continuation: string | undefined;
      do {
        const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: continuation }), { abortSignal: AbortSignal.timeout(8000) });
        for (const object of page.Contents ?? []) {
          assert.ok(object.Key?.startsWith(prefix));
          await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: object.Key }), { abortSignal: AbortSignal.timeout(8000) });
        }
        continuation = page.NextContinuationToken;
      } while (continuation);
      const remaining = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }), { abortSignal: AbortSignal.timeout(8000) });
      assert.equal(remaining.KeyCount ?? remaining.Contents?.length ?? 0, 0, 'Canary storage cleanup failed');
      console.log('RESOURCE_STORAGE_CLEANUP ' + JSON.stringify({ workspaceId: ws, remainingObjects: 0 }));
    } finally {
      s3.destroy(); await app.close(); await dispose();
      if (autoStart === undefined) delete process.env.LOCAL_STORAGE_AUTO_START; else process.env.LOCAL_STORAGE_AUTO_START = autoStart;
    }
  }
});

