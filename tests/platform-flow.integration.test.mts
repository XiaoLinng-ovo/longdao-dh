import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { getPool, closeDatabase, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { renderProductVideo } from '../apps/server/src/infrastructure/media-renderer.ts';

test('isolated commerce flow: upload, preview, review, campaign draft and scoped analytics', { timeout: 90000 }, async (t) => {
  const pool = getPool();
  const storage = getObjectStorage();
  if (!pool || !storage.isConfigured()) return t.skip('Requires configured database and object storage');
  const workspaceId = randomUUID();
  const organizationId = randomUUID();
  const userId = randomUUID();
  const productId = randomUUID();
  const otherProductId = randomUUID();
  const externalId = `verification-${randomUUID()}`;
  const objectKey = `${workspaceId}/verification/flow.mp4`;
  const app = buildApp();
  try {
    await withTransaction(async (client) => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Isolated flow verification']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Isolated flow verification']);
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, `${userId}@verification.invalid`, 'Flow verifier']);
      await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, workspaceId]);
      await client.query("INSERT INTO products(id,workspace_id,title,external_platform,external_id) VALUES($1,$2,'Verification product A','douyin',$3),($4,$2,'Verification product B',NULL,NULL)", [productId, workspaceId, externalId, otherProductId]);
    });
    const session = await createSession(userId, workspaceId);
    const headers = { authorization: `Bearer ${session.token}` };
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: Record<string, unknown>, expected = 200) => {
      const response = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
      assert.equal(response.statusCode, expected, `${method} ${url}: ${response.statusCode}, ${response.body}`);
      return response.json().data;
    };
    const media = await renderProductVideo({
      scenes: [{ headline: 'Flow verification', subline: 'Synthetic test only', bullets: ['No paid provider call'], publishCopy: 'Test fixture' }],
      options: { seconds: 3, fps: 12, width: 360, height: 640 },
    });
    await storage.ensureBucket();
    const signed = await call('POST', '/api/v1/assets/upload-url', { assetType: 'video', mimeType: 'video/mp4', objectKey: 'verification/flow.mp4' });
    assert.equal(signed.objectKey, objectKey);
    const upload = await fetch(signed.url, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: new Uint8Array(media.buffer) });
    assert.equal(upload.status, 200);
    await call('POST', '/api/v1/assets', { bucket: signed.bucket, objectKey: `${workspaceId}/missing.mp4`, assetType: 'video', mimeType: 'video/mp4', byteSize: media.byteSize }, 409);
    const asset = await call('POST', '/api/v1/assets', {
      storageProvider: signed.provider, bucket: signed.bucket, objectKey: signed.objectKey,
      assetType: 'video', mimeType: 'video/mp4', byteSize: media.byteSize, width: media.width, height: media.height, durationSeconds: media.durationSeconds,
    }, 201);
    const material = await call('POST', '/api/v1/video-materials', { assetId: asset.id, productId, title: 'Verification material', durationSeconds: 3 }, 201);
    assert.equal(material.reviewStatus, 'pending');
    const download = await call('GET', `/api/v1/assets/${asset.id}/download-url`);
    const downloaded = Buffer.from(await (await fetch(download.url)).arrayBuffer());
    assert.equal(downloaded.subarray(4, 8).toString('ascii'), 'ftyp');
    assert.equal(downloaded.length, media.byteSize);
    const campaignBody = { productId, videoId: material.id, name: 'Verification campaign', dailyBudget: 1 };
    await call('POST', '/api/v1/campaigns', campaignBody, 404);
    const approved = await call('POST', `/api/v1/video-materials/${material.id}/approve`, {});
    assert.equal(approved.reviewStatus, 'approved');
    const available = await call('GET', '/api/v1/video-materials?reviewStatus=approved&pageSize=100');
    assert.equal(available.items.length, 1);
    assert.ok(available.items[0].sourceUrl);
    await call('POST', '/api/v1/campaigns', { ...campaignBody, productId: otherProductId }, 404);
    const campaign = await call('POST', '/api/v1/campaigns', campaignBody, 201);
    await call('PATCH', `/api/v1/campaigns/${campaign.id}`, { productId: otherProductId }, 404);
    const cleared = await call('PATCH', `/api/v1/campaigns/${campaign.id}`, { videoId: null });
    assert.equal(cleared.videoId, null);
    await call('PATCH', `/api/v1/campaigns/${campaign.id}`, { videoId: material.id });
    const rules = await call('POST', `/api/v1/campaigns/${campaign.id}/rules`, { rules: { stopLoss: true } });
    assert.equal(rules.metadata.rules.stopLoss, true);
    assert.equal((await call('POST', `/api/v1/campaigns/${campaign.id}/submit`, {})).status, 'pending_review');
    assert.equal((await call('POST', `/api/v1/campaigns/${campaign.id}/approve`, {})).status, 'approved');
    await call('PATCH', `/api/v1/campaigns/${campaign.id}`, { name: 'Not editable' }, 409);
    const overview = await call('GET', `/api/v1/analytics/overview?period=7d&productId=${productId}`);
    assert.equal(overview.metrics.campaignCount.value, 1);
    assert.equal((await call('GET', `/api/v1/analytics/overview?period=7d&productId=${otherProductId}`)).metrics.campaignCount.value, 0);
    await call('GET', `/api/v1/analytics/report?period=30d&productId=${productId}`);
    const view = await call('POST', '/api/v1/analytics/views', { name: 'Verification metric', viewType: 'metric', config: { metric: 'overall_roi', period: '7d', productId: externalId } }, 201);
    assert.equal(view.config.productId, productId);
    const metric = await call('GET', `/api/v1/analytics/views/${view.id}/result`);
    assert.equal(metric.query.productId, productId);
    await call('PUT', `/api/v1/analytics/views/${view.id}`, { config: { metric: 'overall_roi', period: '30d', productId: externalId } });
    const csv = await app.inject({ method: 'GET', url: `/api/v1/analytics/export?period=7d&productId=${productId}`, headers });
    assert.equal(csv.statusCode, 200);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.ok(csv.body.includes('Verification campaign'));
    await storage.deleteObject(signed.bucket, signed.objectKey);
    await call('GET', `/api/v1/assets/${asset.id}/download-url`, undefined, 404);
    const missingMaterial = await call('POST', '/api/v1/video-materials', { assetId: asset.id, productId, title: 'Missing object' }, 201);
    await call('POST', `/api/v1/video-materials/${missingMaterial.id}/approve`, {}, 409);
  } finally {
    await app.close();
    await storage.deleteObject(storage.defaultBucket, objectKey);
    // Only this test's random workspace/user IDs are eligible for cleanup.
    await withTransaction(async (client) => {
      await client.query('DELETE FROM campaign_events WHERE campaign_id IN (SELECT id FROM campaigns WHERE workspace_id=$1)', [workspaceId]);
      for (const table of ['outbox_events', 'audit_logs', 'chart_views', 'campaigns', 'video_materials', 'assets', 'products', 'sessions', 'memberships']) {
        await client.query(`DELETE FROM ${table} WHERE workspace_id=$1`, [workspaceId]);
      }
      await client.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
      await client.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
      await client.query('DELETE FROM users WHERE id=$1', [userId]);
    });
    await closeDatabase();
  }
});
