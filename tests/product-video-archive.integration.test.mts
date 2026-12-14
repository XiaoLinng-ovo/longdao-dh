import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../apps/server/src/app.ts';
import { getPool, query, withTransaction, closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { renderProductVideo } from '../apps/server/src/infrastructure/media-renderer.ts';
import { importArchivedSourceVideo } from '../apps/server/src/modules/video-download-service.ts';
import { archiveCollectedPluginVideos, loadArchiveCatalogue, pruneProductVideoArchiveCopies, syncProductVideoArchive } from '../apps/server/src/modules/product-video-archive.ts';
import { scoreVideoMaterial } from '../apps/server/src/modules/video-scoring.ts';
import { importBuyinCsv } from '../apps/server/src/modules/product-selection/csv-importer.ts';

test('product folders → real validated upload → original card playback, incremental/resumable with preserved metrics', { timeout: 120000 }, async t => {
  const storage = getObjectStorage();
  if (!getPool() || !storage.isConfigured()) return t.skip('Database/storage required');
  const organizationId = randomUUID(), workspaceId = randomUUID(), otherWorkspaceId = randomUUID(), userId = randomUUID();
  const root = await mkdtemp(join(tmpdir(), 'longdao-product-archive-'));
  const productsFile = join(root, 'products.csv'), videosFile = join(root, 'videos.csv');
  const productId = '3815009478923911216', secondProduct = '3815009478923911217';
  const firstVideo = '7600000000000000001', secondVideo = '7600000000000000002';
  const app = buildApp();
  const dysyncInternalId = '1234567890123456789';
  let downloadedFromDysync = 0;
  let mediaBuffer: Buffer;
  const dysync = createServer((request, response) => {
    assert.equal(request.headers.cookie, undefined, 'Bridge must not forward Douyin authorization');
    if (request.method === 'POST' && request.url === '/api/Video/paged') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: { total: 1, data: [{ id: dysyncInternalId,
        awemeId: firstVideo, videoSavePath: 'D:/dysync/author/title-not-an-id.mp4' }] } }));
    } else if (request.method === 'GET' && request.url === '/api/Video/play/' + dysyncInternalId) {
      downloadedFromDysync++;
      response.setHeader('Content-Type', 'video/mp4');
      response.end(mediaBuffer);
    } else { response.writeHead(404).end(); }
  });
  try {
    await withTransaction(async client => {
      await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Archive integration']);
      await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3),($4,$2,$3)', [workspaceId, organizationId, 'Archive integration', otherWorkspaceId]);
      await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@archive.invalid', 'Archive operator']);
      await client.query('INSERT INTO platform_administrators(user_id) VALUES($1)', [userId]);
      await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, workspaceId]);
    });
    await writeFile(productsFile, `商品ID,商品标题,行业类目,销量\n${productId},Archive product,家居日用,120\n${secondProduct},Empty product,食品饮料,10\n`);
    await writeFile(videosFile, `商品ID,商品标题,行业类目,视频ID,视频标题,视频链接,发布时间,播放量,视频时长(秒),下单转化率\n${productId},Archive product,家居日用,${firstVideo},Archive first,https://www.douyin.com/video/${firstVideo},2026-10-15 12:00:00,975,3,2.19%\n${productId},Archive product,家居日用,${secondVideo},Archive second,https://www.douyin.com/video/${secondVideo},2026-10-15 12:00:00,1299,3,1.20%\n`);
    await importBuyinCsv({ productsFile, videosFile, workspaceId, dataPeriod: '近30天' });
    const catalogue = await loadArchiveCatalogue(workspaceId);
    assert.equal(catalogue.length, 2);
    assert.equal(catalogue.find(product => product.sourceProductId === secondProduct)!.videos.length, 0);
    const archiveProduct = catalogue.find(product => product.sourceProductId === productId)!;
    assert.equal(archiveProduct.category, '家居日用');
    const sources = archiveProduct.videos;
    const before = (await query<any>('SELECT *,duration_seconds AS "durationSeconds",conversion_rate::float AS "conversionRate" FROM video_materials WHERE workspace_id=$1 ORDER BY id', [workspaceId]))!.rows;
    const dry = await syncProductVideoArchive({ workspaceId, root: join(root, 'archive') });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.summary.videos, 2);
    const prepared = await syncProductVideoArchive({ workspaceId, root: join(root, 'archive'), prepare: true });
    assert.equal(prepared.summary.missing, 2);
    const empty = JSON.parse(await readFile(join(root, 'archive', secondProduct, 'manifest.json'), 'utf8'));
    assert.equal(empty.videos.length, 0);
    assert.equal(empty.title, 'Empty product');
    const media = await renderProductVideo({ scenes: [{ headline: 'Archive fixture', subline: 'Synthetic test only', bullets: [], publishCopy: 'Fixture' }], options: { seconds: 3, fps: 12, width: 360, height: 640 } });
    mediaBuffer = media.buffer;
    await new Promise<void>(resolve => dysync.listen(0, '127.0.0.1', resolve));
    const address = dysync.address() as { port: number };
    const downloads = join(root, 'dysync', 'author');
    await mkdir(downloads, { recursive: true });
    await writeFile(join(downloads, `${secondVideo}_已授权测试视频.mp4`), media.buffer);
    const options = { workspaceId, userId, root: join(root, 'archive'), localRoot: join(root, 'dysync'),
      localFilenameFormat: 'id-title' as const, upload: true, limit: 1 };
    const firstProgress: string[] = [];
    const first = await syncProductVideoArchive({
      ...options,
      localRoot: undefined,
      dysyncUrl: `http://127.0.0.1:${address.port}`,
      onProgress: (message) => firstProgress.push(message),
    });
    assert.equal(first.summary.uploaded, 1, firstProgress.join('\n')); assert.equal(first.summary.deferred, 1);
    assert.equal(downloadedFromDysync, 1, 'Download uses internal ID even when the original file uses a title');
    // Re-running with limit 1 skips the already uploaded file and advances to the second.
    const second = await syncProductVideoArchive(options);
    assert.equal(second.summary.uploaded, 1); assert.equal(second.summary.reused, 1); assert.equal(second.summary.deferred, 0);
    const third = await syncProductVideoArchive(options);
    assert.equal(third.summary.uploaded, 0); assert.equal(third.summary.reused, 2);
    const staging = join(root, 'plugin-videos');
    await mkdir(staging);
    await writeFile(join(staging, `${firstVideo}.mp4`), media.buffer);
    const failures: string[] = [];
    const plugin = { workspaceId, userId, runDirectory: root, productId,
      videoIds: [firstVideo, firstVideo, secondVideo], onFailure: (id: string) => { failures.push(id); } };
    assert.equal(await archiveCollectedPluginVideos(plugin), 1);
    assert.deepEqual(failures, [secondVideo], 'No fallback to non-staged files');
    assert.equal(await archiveCollectedPluginVideos({ ...plugin, productId: secondProduct, videoIds: [firstVideo] }), 1,
      'A verified file matched to another product cannot attach to this product');
    const after = (await query<any>('SELECT *,duration_seconds AS "durationSeconds",conversion_rate::float AS "conversionRate" FROM video_materials WHERE workspace_id=$1 ORDER BY id', [workspaceId]))!.rows;
    assert.equal(after.length, before.length, 'Archive must not duplicate source cards');
    for (let index = 0; index < after.length; index++) {
      const old = before[index], saved = after[index];
      assert.equal(saved.id, old.id); assert.equal(saved.product_id, old.product_id);
      assert.equal(saved.views, old.views); assert.equal(saved.conversionRate, old.conversionRate); assert.equal(saved.duration_seconds, old.duration_seconds);
      assert.deepEqual(saved.metadata.rawCsv, old.metadata.rawCsv);
      assert.equal(saved.metadata.sourceUrl, undefined);
      assert.equal(saved.metadata.originalSourceUrl, undefined);
      assert.equal(scoreVideoMaterial(saved).score, scoreVideoMaterial(old).score);
      assert.equal(saved.metadata.mediaValidated, true); assert.equal(saved.metadata.downloadStatus, 'downloaded'); assert.ok(saved.asset_id);assert.ok(saved.metadata.coverAssetId);
    }
    const assetCount = (await query<{count:string}>('SELECT count(*) FROM assets WHERE workspace_id=$1', [workspaceId]))!.rows[0].count;
    assert.equal(assetCount, '4');
    // A subsequent CSV refresh must not revert uploaded videos to link-only status.
    await importBuyinCsv({ productsFile, videosFile, workspaceId, dataPeriod: '近30天' });
    const refreshed = (await query<any>('SELECT * FROM video_materials WHERE workspace_id=$1', [workspaceId]))!.rows;
    for (const video of refreshed) { assert.equal(video.metadata.mediaValidated, true); assert.equal(video.metadata.downloadStatus, 'downloaded'); assert.ok(video.asset_id); }
    const session = await createSession(userId, workspaceId);
    const response = await app.inject({ method: 'POST', url: '/api/v1/video-materials/preview', headers: { authorization: 'Bearer ' + session.token }, payload: { sourceId: sources[0].sourceId } });
    assert.equal(response.statusCode, 200, response.body);
    const preview = response.json().data;
    assert.equal(preview.materialId, sources[0].sourceId);
    // Storage outages and genuinely missing objects must not look like never-uploaded videos.
    const denied = t.mock.method(storage, 'checkObject', async () => { throw new Error('AccessDenied'); });
    const deniedResponse = await app.inject({ method: 'POST', url: '/api/v1/video-materials/preview', headers: { authorization: 'Bearer ' + session.token }, payload: { sourceId: sources[0].sourceId } });
    assert.equal(deniedResponse.statusCode, 503);
    assert.equal(deniedResponse.json().error.code, 'STORAGE_UNAVAILABLE');
    assert.match(deniedResponse.json().error.message, /无需重复上传/);
    denied.mock.restore();
    const absent = t.mock.method(storage, 'checkObject', async () => false);
    const absentResponse = await app.inject({ method: 'POST', url: '/api/v1/video-materials/preview', headers: { authorization: 'Bearer ' + session.token }, payload: { sourceId: sources[0].sourceId } });
    assert.equal(absentResponse.statusCode, 409);
    assert.equal(absentResponse.json().error.code, 'MATERIAL_OBJECT_MISSING');
    absent.mock.restore();
    const list=await app.inject({method:'GET',url:'/api/v1/video-materials?page=1&pageSize=20&productId='+encodeURIComponent(archiveProduct.productId),headers:{authorization:'Bearer '+session.token}});
    assert.equal(list.statusCode,200);
    for(const item of list.json().data.items){
      assert.ok(item.previewUrl, `missing preview URL: ${JSON.stringify({ id:item.id, assetId:item.assetId, metadata:item.metadata })}`);
      assert.ok(item.coverUrl, `missing cover URL: ${JSON.stringify({ id:item.id, assetId:item.assetId, metadata:item.metadata })}`);
      const image=await app.inject({method:'GET',url:item.coverUrl,headers:{authorization:'Bearer '+session.token}});
      assert.equal(image.statusCode,200);assert.match(image.headers['content-type']??'',/image\/jpeg/);
    }
    const playback = await app.inject({ method: 'GET', url: preview.previewUrl,
      headers: { authorization: 'Bearer ' + session.token, range: 'bytes=0-63' } });
    assert.equal(playback.statusCode, 206); assert.equal(playback.rawPayload.byteLength, 64);
    await writeFile(videosFile, (await readFile(videosFile, 'utf8')).replace(',975,3,', ',875,3,'));
    await importBuyinCsv({ productsFile, videosFile, workspaceId, dataPeriod: '近7天' });
    for (const [period, expected] of [['近7天', 875], ['近30天', 975]] as const) {
      const result = await app.inject({ method: 'GET', url: '/api/v1/video-materials?period=' + encodeURIComponent(period) + '&productId=' + encodeURIComponent(archiveProduct.productId), headers: { authorization: 'Bearer ' + session.token } });
      assert.equal(result.statusCode, 200, result.body);
      const item = result.json().data.items.find(row => row.id === sources[0].sourceId);
      assert.equal(item.views, expected);
      assert.equal(item.assetId, refreshed.find(row => row.id === item.id)!.asset_id);
      assert.equal(item.metadata.coverAssetId, refreshed.find(row => row.id === item.id)!.metadata.coverAssetId);
      assert.equal(item.metadata.mediaValidated, true);
      assert.ok(item.previewUrl && item.coverUrl);
    }
    const keys = (await query<any>('SELECT object_key FROM assets WHERE workspace_id=$1', [workspaceId]))!.rows;
    for (const row of keys) assert.ok(row.object_key.startsWith(`${workspaceId}/products/${archiveProduct.productId}/videos/`));
    const archiveRoot = join(root, 'archive');
    const activeProductFolder = join(archiveRoot, productId);
    const staleProductFolder = join(archiveRoot, '3815009478923911299');
    const unrelatedFolder = join(archiveRoot, 'operator-notes');
    await mkdir(staleProductFolder, { recursive: true });
    await mkdir(unrelatedFolder, { recursive: true });
    await writeFile(join(activeProductFolder, '7600000000000000099.mp4'), media.buffer);
    await writeFile(join(activeProductFolder, '7600000000000000099.jpg'), Buffer.from('stale cover'));
    await writeFile(join(staleProductFolder, '7600000000000000100.mp4'), media.buffer);
    await writeFile(join(unrelatedFolder, 'keep.txt'), 'not platform media');
    const pruned = await pruneProductVideoArchiveCopies(workspaceId, archiveRoot);
    assert.equal(pruned.products, 1);
    assert.equal(pruned.videos, 1);
    assert.equal(pruned.covers, 1);
    await assert.rejects(() => readFile(join(activeProductFolder, '7600000000000000099.mp4')));
    await assert.rejects(() => readFile(join(activeProductFolder, '7600000000000000099.jpg')));
    await assert.rejects(() => readFile(join(staleProductFolder, '7600000000000000100.mp4')));
    assert.equal(await readFile(join(unrelatedFolder, 'keep.txt'), 'utf8'), 'not platform media');
    await assert.rejects(() => importArchivedSourceVideo(otherWorkspaceId, userId, sources[0].sourceId, media.buffer), /写入权限/);
    // Bad files must never create a ready asset or change the original record.
    await query(`UPDATE video_materials SET asset_id=NULL,metadata=metadata || '{"mediaValidated":false,"downloadStatus":"link_only"}'::jsonb
      WHERE workspace_id=$1 AND id=$2`, [workspaceId, sources[1].sourceId]);
    await assert.rejects(() => importArchivedSourceVideo(workspaceId, userId, sources[1].sourceId, Buffer.from('not a video')), /损坏|解码|视频/);
    assert.equal((await query<{asset_id:string|null}>('SELECT asset_id FROM video_materials WHERE workspace_id=$1 AND id=$2', [workspaceId, sources[1].sourceId]))!.rows[0].asset_id, null);
    assert.equal((await query<{count:string}>('SELECT count(*) FROM assets WHERE workspace_id=$1', [workspaceId]))!.rows[0].count, assetCount);

    // A fresh ID-only record exercises the first-upload path through the plugin bridge.
    const pluginVideo = '7600000000000000003';
    await writeFile(videosFile, `商品ID,商品标题,行业类目,视频ID,视频标题,发布时间,播放量,视频时长(秒)\n${secondProduct},Plugin product,食品饮料,${pluginVideo},Plugin fixture,2026-10-15 12:00:00,89,3\n`);
    await importBuyinCsv({ productsFile, videosFile, workspaceId, dataPeriod: '近30天', replace: false });
    const freshSource = (await loadArchiveCatalogue(workspaceId)).find(product => product.sourceProductId === secondProduct)!.videos[0]!;
    assert.equal(freshSource.videoId, pluginVideo);
    assert.equal(freshSource.assetId, null);
    await writeFile(join(staging, `${pluginVideo}.mp4`), media.buffer);
    assert.equal(await archiveCollectedPluginVideos({ ...plugin, productId: secondProduct, videoIds: [pluginVideo],
      onFailure: (_id, reason) => assert.fail(reason) }), 0);
    const pluginPreview = await app.inject({ method: 'POST', url: '/api/v1/video-materials/preview',
      headers: { authorization: 'Bearer ' + session.token }, payload: { sourceId: freshSource.sourceId } });
    assert.equal(pluginPreview.statusCode, 200, pluginPreview.body);
    assert.equal(pluginPreview.json().data.materialId, freshSource.sourceId);
    const pluginPlayback = await app.inject({ method: 'GET', url: pluginPreview.json().data.previewUrl,
      headers: { authorization: 'Bearer ' + session.token, range: 'bytes=0-63' } });
    assert.equal(pluginPlayback.statusCode, 206);

    const previousAsset = (await query<{ id: string; bucket: string; object_key: string }>(`SELECT a.id,a.bucket,a.object_key
      FROM video_materials v JOIN assets a ON a.id=v.asset_id WHERE v.workspace_id=$1 AND v.id=$2`, [workspaceId, freshSource.sourceId]))!.rows[0];
    const reused = await importArchivedSourceVideo(workspaceId, userId, freshSource.sourceId, media.buffer);
    assert.equal(reused.assetId, previousAsset.id);
    assert.equal(reused.reused, true);
    // Simulate a lost object while the database still references the formerly ready asset.
    await storage.deleteObject(previousAsset.bucket, previousAsset.object_key);
    const restored = await importArchivedSourceVideo(workspaceId, userId, freshSource.sourceId, media.buffer);
    assert.equal(restored.materialId, freshSource.sourceId);
    assert.notEqual(restored.assetId, previousAsset.id);
    assert.equal(restored.reused, false);
  } finally {
    if (dysync.listening) await new Promise<void>((resolve, reject) => dysync.close(error => error ? reject(error) : resolve()));
    const objects = await query<{bucket:string;object_key:string}>('SELECT bucket,object_key FROM assets WHERE workspace_id=$1', [workspaceId]);
    for (const object of objects?.rows ?? []) await storage.deleteObject(object.bucket, object.object_key);
    await app.close();
    await withTransaction(async client => {
      for (const table of ['video_download_jobs', 'video_download_batches', 'audit_logs', 'product_metrics', 'workspace_settings', 'video_materials', 'video_fingerprints', 'assets', 'products', 'sessions', 'memberships']) {
        await client.query('DELETE FROM ' + table + ' WHERE workspace_id=ANY($1::uuid[])', [[workspaceId, otherWorkspaceId]]);
      }
      await client.query('DELETE FROM workspaces WHERE id=ANY($1::uuid[])', [[workspaceId, otherWorkspaceId]]);
      await client.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
      await client.query('DELETE FROM platform_administrators WHERE user_id=$1', [userId]);
      await client.query('DELETE FROM users WHERE id=$1', [userId]);
    });
    await rm(root, { recursive: true, force: true });
    await closeDatabase();
  }
});
