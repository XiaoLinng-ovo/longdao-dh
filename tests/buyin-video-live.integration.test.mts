import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { billingTestDatabase } from './billing-test-database.mts';
import { config, bundle } from './buyin-product-delivery.test.mts';
import { query } from '../apps/server/src/infrastructure/postgres.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { videoIdFromUrl } from '../apps/server/src/infrastructure/douyin-player-media.js';
import { commitBuyinProduct } from '../apps/server/src/modules/buyin-product-delivery.js';
import { claimBuyinArchiveJob } from '../apps/server/src/modules/buyin-video-archive.js';
import { downloadBuyinVideo } from '../apps/server/src/modules/buyin-video-downloader.js';
import { ingestDownloadBuffer } from '../apps/server/src/modules/video-download-service.js';

// Explicit opt-in: contacts a real accessible Douyin source, not a mocked page.
test('real Douyin link through Python download, upload, readback and collected material binding', {
  skip: !process.env.BUYIN_LIVE_VIDEO_URL || !process.env.DATABASE_URL, timeout: 300_000,
}, async t => {
  const sourceUrl = process.env.BUYIN_LIVE_VIDEO_URL!;
  const videoId = videoIdFromUrl(sourceUrl);
  assert.ok(videoId);
  const directory = await mkdtemp(join(tmpdir(), 'buyin-live-'));
  const storage = getObjectStorage();
  assert.ok(storage.isConfigured());
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  let dispose: (() => Promise<void>) | undefined;
  let workspace: string | undefined;
  try {
    context = await chromium.launchPersistentContext(directory, {channel: 'chrome', headless: true,
      args: ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']});
    const port = (await readFile(join(directory, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
    const bytes = await downloadBuyinVideo('http://127.0.0.1:' + port, sourceUrl);
    assert.ok(bytes.length > 0);
    t.diagnostic('Real source downloaded: ' + bytes.length + ' bytes; no page/media mocks');
    dispose = await billingTestDatabase();
    const org = randomUUID(), admin = randomUUID(), run = randomUUID();
    workspace = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Live archive verification']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Live archive verification']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [admin, admin+'@test.invalid', 'Archive verification']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [admin, workspace]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [admin]);
    await query("INSERT INTO buyin_collection_runs(id,workspace_id,requested_by,trigger_source,status,config) VALUES($1,$2,$3,'manual','running',$4::jsonb)", [run, workspace, admin, JSON.stringify(config)]);
    const product = bundle();
    for (const period of product.periods) {
      period.videos[0]['\u89c6\u9891ID'] = videoId;
      period.videos[0]['\u89c6\u9891\u94fe\u63a5'] = sourceUrl;
    }
    await commitBuyinProduct(run, workspace, config, product);
    await query("UPDATE video_download_jobs SET updated_at=now()-interval '20 seconds' WHERE workspace_id=$1", [workspace]);
    const job = await claimBuyinArchiveJob(workspace, admin);
    assert.ok(job);
    assert.equal(job.sourceUrl, sourceUrl);
    const material = await ingestDownloadBuffer(job, bytes, true);
    assert.equal(material, job.sourceId);
    const row = (await query(`SELECT v.metadata,a.bucket,a.object_key,a.byte_size,a.checksum,a.mime_type,a.duration_seconds,
      c.id AS cover_id FROM video_materials v JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
      JOIN assets c ON c.id::text=v.metadata->>'coverAssetId' AND c.workspace_id=v.workspace_id
      WHERE v.id=$1`, [material]))!.rows[0];
    const stored = await storage.readObject(row.bucket, row.object_key, 250*1024*1024);
    assert.equal(stored.length, Number(row.byte_size));
    assert.equal(createHash('sha256').update(stored).digest('hex'), row.checksum);
    assert.equal(row.mime_type, 'video/mp4');
    assert.ok(Number(row.duration_seconds) > 0);
    assert.equal(row.metadata.mediaValidated, true);
    assert.equal(row.metadata.downloadStatus, 'downloaded');
    assert.ok(row.cover_id);
    assert.equal((await query('SELECT count(*)::int AS n FROM video_materials WHERE workspace_id=$1', [workspace]))!.rows[0].n, 1);
    t.diagnostic('Real video uploaded and read back: ' + stored.length + ' bytes, duration ' + row.duration_seconds + 's; checksum and source binding verified');
  } finally {
    if (workspace) {
      const objects = await query('SELECT bucket,object_key FROM assets WHERE workspace_id=$1', [workspace]);
      for (const row of objects?.rows ?? []) await storage.deleteObject(row.bucket, row.object_key);
    }
    await dispose?.();
    await context?.close();
    await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 300});
  }
});
