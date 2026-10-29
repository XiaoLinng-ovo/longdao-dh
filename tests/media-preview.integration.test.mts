import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('ordinary cookie sessions can preview videos and analysis frames without accessing private storage', {
  skip: !process.env.DATABASE_URL, timeout: 120000,
}, async t => {
  const dispose = await billingTestDatabase();
  const oldRedis = process.env.REDIS_URL, oldShared = process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID;
  delete process.env.REDIS_URL;
  const publisher = randomUUID(), workspace = randomUUID(), unrelated = randomUUID(), user = randomUUID(), org = randomUUID();
  process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = publisher;
  const storage = getObjectStorage();
  const original = { isConfigured: storage.isConfigured, checkObject: storage.checkObject, headObject: storage.headObject, openObject: storage.openObject };
  const video = randomUUID(), privateVideo = randomUUID(), ownVideo = randomUUID();
  const asset = randomUUID(), ownAsset = randomUUID(), frame = randomUUID(), foreignFrame = randomUUID(), task = randomUUID();
  const bytes = Buffer.from('0123456789abcdef');
  const reads: string[] = [];
  storage.isConfigured = () => true;
  storage.checkObject = async () => true;
  storage.headObject = async () => true;
  storage.openObject = async (_bucket, key, range) => {
    reads.push(key);
    if (key === 'missing') throw Object.assign(new Error('Missing object'), { $metadata: { httpStatusCode: 404 } });
    if (key === 'outage') throw new Error('Storage offline');
    let start = 0, end = bytes.length - 1;
    if (range) {
      const [left, right] = range.slice(6).split('-');
      start = left ? Number(left) : Math.max(0, bytes.length - Number(right));
      end = left && right ? Math.min(Number(right), end) : end;
      if (start > end) throw Object.assign(new Error('Invalid range'), { $metadata: { httpStatusCode: 416 } });
    }
    const body = bytes.subarray(start, end + 1);
    return { body: Readable.from([body]), contentLength: body.length,
      contentRange: range ? 'bytes ' + start + '-' + end + '/' + bytes.length : undefined };
  };
  const app = buildApp(); app.log.level = 'silent';
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Media preview test']);
    for (const id of [publisher, workspace, unrelated]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, org, 'Preview fixture']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', 'Ordinary preview account']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, workspace]);
    const product = randomUUID();
    await query("INSERT INTO products(id,workspace_id,external_platform,external_id,title,metadata) VALUES($1,$2,'doubao_search','media-test','Shared product','{\"collectionFormat\":\"buyin-csv-v1\"}'::jsonb)", [product, publisher]);
    for (const [id, scope, mime, key] of [[asset, publisher, 'video/mp4', 'shared-video'], [ownAsset, workspace, 'video/mp4', 'own-video'], [frame, workspace, 'image/jpeg', 'own-frame'], [foreignFrame, unrelated, 'image/jpeg', 'foreign-frame']]) {
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'private-bucket',$3,$4,$5,16,'ready',$6::jsonb)",
        [id, scope, key, mime.startsWith('video') ? 'video' : 'thumbnail', mime, id === frame ? JSON.stringify({ kind: 'analysis-frame', taskId: task, timestampSeconds: 1 }) : '{}']);
    }
    for (const [id, scope, a, p, metadata] of [[video, publisher, asset, product, { collectionFormat: 'buyin-csv-v1', originalSourceId: 'public-alias' }], [privateVideo, publisher, asset, null, { originalSourceId: 'public-alias' }], [ownVideo, workspace, ownAsset, null, {}]]) {
      await query("INSERT INTO video_materials(id,workspace_id,asset_id,product_id,title,metadata) VALUES($1,$2,$3,$4,'Preview video',$5::jsonb)", [id, scope, a, p, JSON.stringify(metadata)]);
    }
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key) VALUES($1,$2,'frame-analysis','succeeded',$3)", [task, workspace, randomUUID()]);
    await query("INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)", [workspace, task, JSON.stringify({ analysisEvidence: { analysisBasis: 'video-frames', frames: [{ assetId: frame, timestampSeconds: 1 }] } })]);
    const session = await createSession(user, workspace);
    const headers = { cookie: 'ld_session=' + session.token };
    const get = (url: string, extra = {}) => app.inject({ method: 'GET', url, headers: { ...headers, ...extra } });
    await t.test('frame URLs stay on the platform and deliver actual image bytes', async () => {
      const versions = await get('/api/v1/generation-tasks/' + task + '/versions');
      assert.equal(versions.statusCode, 200, versions.body);
      const url = versions.json().data[0].parameters.analysisEvidence.frames[0].url;
      assert.equal(url, '/api/v1/assets/' + frame + '/content');
      const response = await get(url);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers['content-type'], 'image/jpeg');
      assert.deepEqual(response.rawPayload, bytes);
      assert.equal(response.headers.location, undefined);
      assert.equal(response.headers['cache-control'], 'private, no-store');
    });
    await t.test('shared and own videos stream full data, open-ended and suffix ranges', async () => {
      const preview = await app.inject({ method: 'POST', url: '/api/v1/video-materials/preview', headers: { ...headers, origin: 'http://localhost:5173' }, payload: { sourceId: video } });
      assert.equal(preview.statusCode, 200, preview.body);
      assert.equal(preview.json().data.previewUrl, '/api/v1/video-materials/' + video + '/media');
      for (const id of [video, ownVideo, 'public-alias']) {
        const url = '/api/v1/video-materials/' + id + '/media';
        const full = await get(url);
        assert.equal(full.statusCode, 200, full.body);
        assert.equal(full.headers['content-type'], 'video/mp4');
        assert.deepEqual(full.rawPayload, bytes);
        for (const [range, expected, contentRange] of [['bytes=2-5', bytes.subarray(2, 6), 'bytes 2-5/16'], ['bytes=12-', bytes.subarray(12), 'bytes 12-15/16'], ['bytes=-4', bytes.subarray(12), 'bytes 12-15/16']]) {
          const partial = await get(url, { range });
          assert.equal(partial.statusCode, 206, partial.body);
          assert.equal(partial.headers['content-range'], contentRange);
          assert.equal(partial.headers['accept-ranges'], 'bytes');
          assert.equal(partial.headers['content-length'], String(expected.length));
          assert.deepEqual(partial.rawPayload, expected);
        }
      }
    });
    await t.test('unauthenticated and private cross-workspace requests never read storage', async () => {
      const before = reads.length;
      assert.equal((await app.inject({ method: 'GET', url: '/api/v1/video-materials/' + video + '/media' })).statusCode, 401);
      assert.equal((await get('/api/v1/video-materials/' + privateVideo + '/media')).statusCode, 404);
      assert.equal((await get('/api/v1/assets/' + foreignFrame + '/content')).statusCode, 404);
      assert.equal((await get('/api/v1/assets/' + asset + '/content')).statusCode, 404);
      assert.equal(reads.length, before);
    });
    await t.test('invalid ranges and missing objects fail explicitly without redirects', async () => {
      const url = '/api/v1/video-materials/' + ownVideo + '/media';
      for (const range of ['bytes=99-', 'bytes=5-2', 'bytes=0-1,4-5', 'invalid']) {
        const response = await get(url, { range });
        assert.equal(response.statusCode, 416);
        assert.equal(response.headers['content-range'], 'bytes */16');
      }
      for (const [key, status] of [['missing', 404], ['outage', 503]]) {
        await query('UPDATE assets SET object_key=$2 WHERE id=$1', [ownAsset, key]);
        assert.equal((await get(url)).statusCode, status);
      }
      await query("UPDATE assets SET mime_type='text/html' WHERE id=$1", [frame]);
      assert.equal((await get('/api/v1/assets/' + frame + '/content')).statusCode, 404);
    });
  } finally {
    Object.assign(storage, original);
    await app.close(); await dispose();
    if (oldRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = oldRedis;
    if (oldShared === undefined) delete process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID; else process.env.PRODUCT_SELECTION_SHARED_WORKSPACE_ID = oldShared;
  }
});
