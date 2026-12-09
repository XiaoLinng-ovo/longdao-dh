import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { enqueueBuyinVideoArchive, claimBuyinArchiveJob, releaseBuyinArchiveJob, registerBuyinArchiveRoutes } from '../apps/server/src/modules/buyin-video-archive.js';
import { commitBuyinProduct } from '../apps/server/src/modules/buyin-product-delivery.js';
import { claimDownloadJob, getDownloadBatch } from '../apps/server/src/modules/video-download-service.js';
import { ingestDownloadBuffer } from '../apps/server/src/modules/video-download-service.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { renderProductVideo } from '../apps/server/src/infrastructure/media-renderer.js';
import { registerBuyinBrowserLoginRoutes, videoBrowserLogins } from '../apps/server/src/modules/buyin-browser-login.js';
import { config, bundle } from './buyin-product-delivery.test.mts';
import { BuyinBrowserLogins } from '../apps/server/src/modules/buyin-browser-login.js';
import { VideoBrowserInteractionRequired } from '../apps/server/src/modules/buyin-video-downloader.js';
import { processNextBuyinArchive } from '../apps/server/src/workers/buyin-video-archive.js';

test('automatic archive transaction, deduplication, three attempts, fencing, recovery, backfill and permissions', {skip: !process.env.DATABASE_URL, timeout: 90000}, async t => {
  const dispose = await billingTestDatabase();
  const app = Fastify();
  const storage = getObjectStorage();
  let workspace: string | undefined;
  try {
    const org = randomUUID(), other = randomUUID(), admin = randomUUID();
    workspace = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Archive tests']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3),($4,$2,$3)', [workspace, org, 'Archive tests', other]);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [admin, admin+'@test.invalid', 'Archive admin']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')", [admin, workspace]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [admin]);
    const run = randomUUID();
    await query("INSERT INTO buyin_collection_runs(id,workspace_id,requested_by,trigger_source,status,config) VALUES($1,$2,$3,'manual','running',$4::jsonb)", [run, workspace, admin, JSON.stringify(config)]);
    await t.test('product delivery saves both periods without starting the legacy URL downloader', async () => {
      const broken = bundle(); broken.periods[1].videos[0]['视频链接'] = 'https://invalid.invalid';
      await assert.rejects(commitBuyinProduct(run, workspace, config, broken));
      assert.equal((await query('SELECT count(*)::int AS n FROM video_download_jobs'))!.rows[0].n, 0);
      await commitBuyinProduct(run, workspace, config, bundle());
      await commitBuyinProduct(run, workspace, config, bundle());
      assert.equal((await query('SELECT count(*)::int AS n FROM video_download_jobs'))!.rows[0].n, 0);
      const collected = (await query('SELECT metadata FROM video_materials WHERE workspace_id=$1 AND metadata->>\'sourceVideoId\'=$2',
        [workspace, bundle().periods[0]!.videos[0]!['视频ID']]))!.rows[0].metadata;
      assert.equal(collected.sourceUrl, undefined);
      assert.ok(collected.coverUrl);
      const sourceUrl = `https://www.douyin.com/video/${bundle().periods[0]!.videos[0]!['视频ID']}`;
      await query('UPDATE video_materials SET metadata=jsonb_set(metadata,\'{sourceUrl}\',$3::jsonb) WHERE workspace_id=$1 AND metadata->>\'sourceVideoId\'=$2',
        [workspace, bundle().periods[0]!.videos[0]!['视频ID'], JSON.stringify(sourceUrl)]);
      await withTransaction(client => enqueueBuyinVideoArchive(client, workspace!, admin));
      assert.equal((await query('SELECT count(*)::int AS n FROM video_download_jobs'))!.rows[0].n, 1);
      assert.equal(await withTransaction(client => enqueueBuyinVideoArchive(client, workspace!, admin)), 0);
      assert.equal(await claimDownloadJob('browser', workspace), undefined, 'standalone agents must not consume auto archive jobs');
      const batch=(await query('SELECT batch_id FROM video_download_jobs WHERE workspace_id=$1',[workspace]))!.rows[0].batch_id;
      assert.equal((await getDownloadBatch(workspace!,admin,batch)).purpose,'buyin-auto-archive');
    });
    const age = () => query("UPDATE video_download_jobs SET updated_at=now()-interval '20 seconds' WHERE workspace_id=$1", [workspace]);
    await t.test('verification through the worker preserves the persisted budget and allows the same job after recovery', async () => {
      let emit!: (message: any) => void;
      const logins = new BuyinBrowserLogins(async message => {
        emit = message;
        return {send() {}, async close() {}};
      }, Date.now, 'douyin');
      try {
        await logins.start(workspace!, admin);
        emit({type: 'endpoint', endpoint: 'http://127.0.0.1:12345'});
        emit({type: 'state', status: 'ready'});
        await age();
        const before = (await query('SELECT id,attempts FROM video_download_jobs WHERE workspace_id=$1', [workspace]))!.rows[0];
        const deps = {
          logins, async verify() {}, claim: claimBuyinArchiveJob, release: releaseBuyinArchiveJob,
          async download(): Promise<Buffer> {throw new VideoBrowserInteractionRequired('late verification');},
          async ingest(): Promise<string> {assert.fail('verification must not ingest a video');},
        };
        assert.equal(await processNextBuyinArchive(deps), true);
        const after = (await query('SELECT id,status,attempts,lease_token FROM video_download_jobs WHERE id=$1', [before.id]))!.rows[0];
        assert.equal(after.status, 'awaiting_rpa');
        assert.equal(after.attempts, before.attempts);
        assert.equal(after.lease_token, null);
        assert.equal((await logins.get(workspace!, admin)).status, 'waiting');
        assert.equal(await processNextBuyinArchive(deps), false);
        emit({type: 'state', status: 'ready'});
        await age();
        const recovered = (await claimBuyinArchiveJob(workspace!, admin))!;
        assert.equal(recovered.id, before.id);
        assert.equal(recovered.attempts, before.attempts + 1);
        await releaseBuyinArchiveJob(recovered, true);
      } finally {await logins.close();}
    });
    await t.test('workspace isolation, login does not exhaust budget, exactly three failures then skip', async () => {
      await age();
      assert.equal(await claimBuyinArchiveJob(other, admin), undefined);
      let job = (await claimBuyinArchiveJob(workspace, admin))!;
      assert.equal(job.attempts, 1);
      await releaseBuyinArchiveJob(job, true);
      await age();
      job = (await claimBuyinArchiveJob(workspace, admin))!; assert.equal(job.attempts, 1);
      await releaseBuyinArchiveJob(job, false, 'HTTP 404');
      await age();
      const second = (await claimBuyinArchiveJob(workspace, admin))!;
      await releaseBuyinArchiveJob(job, false, 'stale callback');
      assert.equal((await query('SELECT lease_token FROM video_download_jobs WHERE id=$1', [job.id]))!.rows[0].lease_token, second.leaseToken);
      await releaseBuyinArchiveJob(second, false, 'HTTP 404'); await age();
      const third = (await claimBuyinArchiveJob(workspace, admin))!; assert.equal(third.attempts, 3);
      await releaseBuyinArchiveJob(third, false, 'HTTP 404'); await age();
      assert.equal(await claimBuyinArchiveJob(workspace, admin), undefined);
      assert.equal((await query('SELECT status FROM video_download_jobs WHERE id=$1', [third.id]))!.rows[0].status, 'failed');
    });
    await t.test('admin-only controls, retry and interrupted lease recovery', async () => {
      await registerBuyinArchiveRoutes(app);
      await registerBuyinBrowserLoginRoutes(app, videoBrowserLogins, '/api/v1/video-browser-login');
      const session = await createSession(admin, workspace), headers = {authorization: 'Bearer '+session.token};
      const noAuth = await app.inject({method: 'GET', url: '/api/v1/buyin-video-archive'});
      assert.equal(noAuth.statusCode, 401);
      await query('DELETE FROM platform_administrators WHERE user_id=$1',[admin]);
      for (const role of ['tenant_admin', 'brand_operator', 'agency_operator']) {
        await query('UPDATE memberships SET role=$3 WHERE user_id=$1 AND workspace_id=$2', [admin, workspace, role]);
        assert.equal(await claimBuyinArchiveJob(workspace!, admin), undefined, 'revoked browser sessions cannot keep claiming jobs');
        for (const [method, path] of [['GET',''], ['POST','/backfill'], ['POST','/retry']] as const) {
          const res = await app.inject({method, url: '/api/v1/buyin-video-archive'+path, headers});
          assert.equal(res.statusCode, 403, res.body);
        }
        for(const method of ['GET','POST'] as const){
          const response=await app.inject({method,url:'/api/v1/video-browser-login',headers});
          assert.equal(response.statusCode,403,response.body);
        }
      }
      await query("UPDATE memberships SET role='tenant_admin' WHERE user_id=$1 AND workspace_id=$2", [admin, workspace]);
      await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[admin]);
      await query("UPDATE memberships SET status='disabled' WHERE user_id=$1 AND workspace_id=$2",[admin,workspace]);
      assert.equal(await claimBuyinArchiveJob(workspace!,admin),undefined);
      assert.equal((await app.inject({method:'GET',url:'/api/v1/buyin-video-archive',headers})).statusCode,403);
      await query("UPDATE memberships SET status='active' WHERE user_id=$1 AND workspace_id=$2",[admin,workspace]);
      const retry = await app.inject({method: 'POST', url: '/api/v1/buyin-video-archive/retry', headers});
      assert.equal(retry.statusCode, 200, retry.body); assert.equal(retry.json().data.queued, 1);
      await age();
      const job = (await claimBuyinArchiveJob(workspace, admin))!;
      await query("UPDATE video_download_jobs SET lease_until=now()-interval '1 minute' WHERE id=$1", [job.id]);
      assert.equal(await claimBuyinArchiveJob(workspace, admin), undefined);
      await age();
      const recovered = (await claimBuyinArchiveJob(workspace, admin))!;
      assert.equal(recovered.attempts, 2); assert.notEqual(recovered.leaseToken, job.leaseToken);
      const status = await app.inject({method: 'GET', url: '/api/v1/buyin-video-archive', headers});
      assert.equal(status.statusCode, 200); assert.equal(status.json().data.counts.downloading, 1);
    });
    await t.test('real MP4 upload is verified and bound to the existing collected row, not duplicated', async child => {
      if (!storage.isConfigured()) return child.skip('Object storage is not configured');
      const count = (await query('SELECT count(*)::int AS n FROM video_materials WHERE workspace_id=$1', [workspace]))!.rows[0].n;
      await query("UPDATE video_download_jobs SET status='awaiting_rpa',attempts=0,lease_token=NULL,lease_until=NULL,updated_at=now()-interval '20 seconds' WHERE workspace_id=$1", [workspace]);
      const bad = (await claimBuyinArchiveJob(workspace!, admin))!;
      await assert.rejects(ingestDownloadBuffer(bad, Buffer.from('not an MP4'), true));
      assert.equal((await query('SELECT asset_id FROM video_materials WHERE id::text=$1', [bad.sourceId]))!.rows[0].asset_id, null);
      await releaseBuyinArchiveJob(bad, false); await age();
      const job = (await claimBuyinArchiveJob(workspace!, admin))!;
      const bytes = await renderProductVideo({scenes: [{headline: 'Archive test', subline: 'Synthetic file', bullets: ['Verification'], publishCopy: 'Fixture'}],
        options: {seconds: 3, fps: 12, width: 360, height: 640}});
      const materialId = await ingestDownloadBuffer(job, bytes.buffer, true);
      assert.equal(materialId, job.sourceId);
      const row = (await query(`SELECT v.asset_id,v.metadata,a.status,a.byte_size,a.bucket,a.object_key FROM video_materials v
        JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id WHERE v.id=$1`, [materialId]))!.rows[0];
      assert.equal(row.status, 'ready'); assert.equal(row.metadata.mediaValidated, true);
      assert.equal(row.metadata.downloadStatus, 'downloaded'); assert.ok(Number(row.byte_size) > 0);
      assert.ok((await storage.readObject(row.bucket, row.object_key, 250*1024*1024)).length > 0);
      assert.equal((await query('SELECT count(*)::int AS n FROM video_materials WHERE workspace_id=$1', [workspace]))!.rows[0].n, count);
      assert.equal(await withTransaction(client => enqueueBuyinVideoArchive(client, workspace!, admin)), 0);
    });
  } finally {
    await app.close();
    const objects = workspace ? await query('SELECT bucket,object_key FROM assets WHERE workspace_id=$1', [workspace]) : undefined;
    for (const row of objects?.rows ?? []) await storage.deleteObject(row.bucket, row.object_key).catch(() => undefined);
    await dispose();
  }
});
