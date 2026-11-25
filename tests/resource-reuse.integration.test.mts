import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { test, mock } from 'node:test';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.js';
import { archiveAsset, archiveCompletedGeneration, archiveMaterial } from '../apps/server/src/modules/resource-center-service.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('resource reuse resolves personal, valid assets without copying files', { skip: !process.env.DATABASE_URL, timeout: 180000 }, async t => {
  const dispose = await billingTestDatabase();
  const redis = process.env.REDIS_URL; delete process.env.REDIS_URL;
  const app = buildApp(); app.log.level = 'silent';
  const objects = new Map<string, Buffer>();
  const writes = mock.method(S3CompatibleStorage.prototype, 'putObject', async () => { throw new Error('Reuse must not upload'); });
  mock.method(S3CompatibleStorage.prototype, 'headObject', async (_bucket: string, key: string) => objects.has(key));
  mock.method(S3CompatibleStorage.prototype, 'checkObject', async (_bucket: string, key: string) => objects.has(key));
  mock.method(S3CompatibleStorage.prototype, 'readObject', async (_bucket: string, key: string) => objects.get(key)!);
  mock.method(S3CompatibleStorage.prototype, 'openObject', async (_bucket: string, key: string) => ({ body: Readable.from(objects.get(key)!), contentLength: objects.get(key)!.length }));
  const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#29a67b' } }).png().toBuffer();
  const directory = await mkdtemp(join(tmpdir(), 'resource-reuse-test-'));
  async function user(role = 'brand_operator', workspaceId?: string) {
    const id = randomUUID(), workspace = workspaceId ?? randomUUID();
    if (!workspaceId) {
      const org = randomUUID(); await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Reuse test']);
      await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Reuse test']);
    }
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, `${id}@test.invalid`, 'Reuse test']);
    await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspace, role]);
    if(!workspaceId)await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) SELECT organization_id,$2,'all_features',now()+interval '30 days' FROM workspaces WHERE id=$1",[workspace,id]);
    return { id, workspaceId: workspace, token: (await createSession(id, workspace)).token };
  }
  type User = Awaited<ReturnType<typeof user>>;
  async function call(who: User | null, method: 'GET' | 'POST' | 'PUT', path: string, payload?: unknown, status = 200) {
    const response = await app.inject({ method, url: `/api/v1/${path}`, headers: who ? { authorization: `Bearer ${who.token}` } : {}, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, status, response.body); return response.json().data;
  }
  async function asset(who: User, bytes = image, video = false, title = '可复用图片') {
    const id = randomUUID(); objects.set(id, bytes);
    await query(`INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status)
      VALUES($1::uuid,$2,'s3','test',$1::text,$3,$4,$5,'ready')`, [id, who.workspaceId, video ? 'video' : 'image', video ? 'video/mp4' : 'image/png', bytes.length]);
    await withTransaction(client => archiveAsset(client, { workspaceId: who.workspaceId, userId: who.id, type: 'manual', sourceId: id }, id, title));
    const list = await call(who, 'GET', `resource-center/items?category=${video ? 'video' : 'image'}&pageSize=100`);
    return { id, resourceId: list.items.find((item: { assetId: string }) => item.assetId === id).id };
  }
  const resolve = (who: User | null, ids: string[], extra: Record<string, unknown> = {}, status = 200) => call(who, 'POST', 'resource-center/resolve', { resourceIds: ids, purpose: 'reference-image', ...extra }, status);
  try {
    await promisify(execFile)(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=12:d=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(directory, 'fixture.mp4')]);
    const video = await readFile(join(directory, 'fixture.mp4'));
    const owner = await user(), peer = await user('brand_operator', owner.workspaceId), foreign = await user(), reviewer = await user('reviewer', owner.workspaceId);
    const picture = await asset(owner), foreignPicture = await asset(foreign);
    const clip = await asset(owner, video, true, '可复用视频');
    const session = (await call(owner, 'POST', 'recreation-sessions', {})).id;
    const beforeAssets = (await query('SELECT count(*) FROM assets'))!.rows[0].count;

    await t.test('resolves projected image group IDs and preserves existing assets', async () => {
      const result = await resolve(owner, [picture.resourceId]);
      assert.deepEqual(result.items.map((v: { assetId: string }) => v.assetId), [picture.id]);
      assert.equal((await query('SELECT count(*) FROM assets'))!.rows[0].count, beforeAssets);
      assert.equal(writes.mock.callCount(), 0);
    });
    await t.test('enforces session, workspace and personal visibility', async () => {
      await resolve(null, [picture.resourceId], {}, 401);
      await resolve(peer, [picture.resourceId], {}, 404);
      await resolve(owner, [foreignPicture.resourceId], {}, 404);
      await resolve(reviewer, [picture.resourceId], {}, 403);
      await resolve(owner, [randomUUID()], {}, 404);
      await resolve(owner, [picture.id], {}, 404);
    });
    await t.test('honors hidden image groups and usage-rights confirmation', async () => {
      await call(owner, 'POST', 'resource-center/manage', { ids: [picture.resourceId], action: 'hide' });
      await resolve(owner, [picture.resourceId], {}, 404);
      await call(owner, 'POST', 'resource-center/manage', { ids: [picture.resourceId], action: 'restore' });
      await resolve(owner, [picture.resourceId], { purpose: 'brand-image' }, 400);
      assert.equal((await resolve(owner, [picture.resourceId], { purpose: 'brand-image', rightsConfirmed: true })).items[0].assetId, picture.id);
      await resolve(owner, [picture.resourceId, foreignPicture.resourceId], { purpose: 'brand-image', rightsConfirmed: true }, 400);
      await resolve(owner, [picture.resourceId], { recreationSessionId: session }, 400);
    });
    await t.test('checks actual objects, image decoding, type, dimensions and declared size', async () => {
      objects.delete(picture.id); await resolve(owner, [picture.resourceId], {}, 409); objects.set(picture.id, image);
      const corrupt = await asset(owner, Buffer.from('not an image'), false, '坏图片');
      await resolve(owner, [corrupt.resourceId], {}, 422);
      await query('UPDATE assets SET byte_size=byte_size+1 WHERE id=$1', [picture.id]);
      await resolve(owner, [picture.resourceId], {}, 422);
      await query('UPDATE assets SET byte_size=byte_size-1 WHERE id=$1', [picture.id]);
      await resolve(owner, [clip.resourceId], {}, 422);
      await query("UPDATE assets SET status='rejected' WHERE id=$1", [picture.id]);
      await resolve(owner, [picture.resourceId], {}, 409);
      await query("UPDATE assets SET status='ready' WHERE id=$1", [picture.id]);
      const huge = await asset(owner, await sharp({ create: { width: 5000, height: 5000, channels: 3, background: '#fff' } }).png().toBuffer(), false, '超大图');
      await resolve(owner, [huge.resourceId], {}, 422);
    });
    await t.test('requires a current recreation session and creates one idempotent reference per session', async () => {
      const options = { purpose: 'reference-video', rightsConfirmed: true, recreationSessionId: session };
      await resolve(owner, [clip.resourceId], { purpose: 'reference-video' }, 400);
      await resolve(owner, [clip.resourceId], { purpose: 'reference-video', rightsConfirmed: true }, 400);
      await resolve(owner, [clip.resourceId], { ...options, recreationSessionId: randomUUID() }, 404);
      const results = await Promise.all([resolve(owner, [clip.resourceId], options), resolve(owner, [clip.resourceId], options)]);
      assert.equal(results[0].items[0].materialId, results[1].items[0].materialId);
      const saved = (await query('SELECT asset_id,metadata FROM video_materials WHERE id=$1', [results[0].items[0].materialId]))!.rows[0];
      assert.equal(saved.asset_id, clip.id); assert.equal(saved.metadata.recreationSessionId, session); assert.equal(saved.metadata.usageRightsConfirmed, true);
      const second = (await call(owner, 'POST', 'recreation-sessions', {})).id;
      assert.notEqual((await resolve(owner, [clip.resourceId], { ...options, recreationSessionId: second })).items[0].materialId, results[0].items[0].materialId);
    });
    await t.test('rolls back mixed selections if any resource is invalid', async () => {
      const another = (await call(owner, 'POST', 'recreation-sessions', {})).id;
      await resolve(owner, [clip.resourceId, picture.resourceId], { purpose: 'reference-video', rightsConfirmed: true, recreationSessionId: another }, 422);
      assert.equal((await query("SELECT count(*) FROM video_materials WHERE metadata->>'recreationSessionId'=$1", [another]))!.rows[0].count, '0');
    });

    const product = randomUUID();
    await query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)', [product, owner.workspaceId, '引用测试商品']);
    async function job(options: { sourceId?: string; attach?: boolean; paused?: boolean; status?: string } = {}) {
      const batchId = randomUUID(), jobId = randomUUID(), sourceId = options.sourceId ?? randomUUID();
      await query('INSERT INTO video_download_batches(id,workspace_id,created_by,request_key,selection) VALUES($1,$2,$3,$4,$5::jsonb)',
        [batchId, owner.workspaceId, owner.id, randomUUID(), JSON.stringify({ sourceIds: [sourceId], productIds: [product], purpose: 'preview-upload', ...(options.paused ? { pausedAt: new Date().toISOString() } : {}) })]);
      await query(`INSERT INTO video_download_jobs(id,batch_id,workspace_id,ordinal,source_id,source_url,source_metadata,product_id,mode,status,lease_until)
        VALUES($1,$2,$3,0,$4,'https://www.douyin.com/video/123',$5::jsonb,$6,'direct',$7,now()+interval '10 minutes')`,
        [jobId, batchId, owner.workspaceId, sourceId, JSON.stringify({ id: sourceId, productId: product, title: '原视频', attachToSource: options.attach ?? false }), product, options.status ?? 'queued']);
      return { batchId, jobId, path: `video-downloads/${batchId}/jobs/${jobId}/reuse` };
    }
    const confirmations = { resourceId: clip.resourceId, originalConfirmed: true, rightsConfirmed: true };
    await t.test('requires both confirmations, owned batch and an idle, unpaused job', async () => {
      const pending = await job();
      await call(owner, 'POST', pending.path, { ...confirmations, originalConfirmed: false }, 400);
      await call(owner, 'POST', pending.path, { ...confirmations, rightsConfirmed: false }, 400);
      await call(peer, 'POST', pending.path, confirmations, 404);
      await call(owner, 'POST', (await job({ paused: true })).path, confirmations, 409);
      await call(owner, 'POST', (await job({ status: 'downloading' })).path, confirmations, 409);
    });
    await t.test('reuses an original video idempotently, preserving collected metrics', async () => {
      const source = randomUUID();
      await query(`INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,views,conversion_rate,metadata)
        VALUES($1,$2,$3,'采集标题','pending',12345,6.8,'{"collectionFormat":"buyin-csv-v1","collectedMarker":"keep","downloadStatus":"link_only","sourceUrl":"https://www.douyin.com/video/123"}')`, [source, owner.workspaceId, product]);
      const pending = await job({ sourceId: source, attach: true });
      const result = await call(owner, 'POST', pending.path, confirmations);
      assert.equal(result.ready, true); assert.equal(result.jobs[0].materialId, source);
      assert.equal(result.jobs[0].preparationMethod, 'workspace_existing');
      const saved = (await query('SELECT asset_id,title,views,conversion_rate,metadata FROM video_materials WHERE id=$1', [source]))!.rows[0];
      assert.equal(saved.asset_id, clip.id); assert.equal(saved.title, '采集标题'); assert.equal(Number(saved.views), 12345); assert.equal(Number(saved.conversion_rate), 6.8);
      assert.equal(saved.metadata.collectedMarker, 'keep'); assert.equal(saved.metadata.originalConfirmed, true);
      await call(owner, 'POST', pending.path, confirmations);
      const other = await asset(owner, video, true, '另一个视频');
      await call(owner, 'POST', pending.path, { ...confirmations, resourceId: other.resourceId }, 409);
      assert.equal(writes.mock.callCount(), 0);
    });
    await t.test('preserves AI generation identity while merging an original-link placeholder', async () => {
      const ai = await asset(owner, video, true, '生成结果'), task = randomUUID(), source = randomUUID();
      await query(`INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by,output_asset_id)
        VALUES($1,$2,'product-video','succeeded',$3,$4,$5)`, [task, owner.workspaceId, randomUUID(), owner.id, ai.id]);
      await withTransaction(client => archiveCompletedGeneration(client, owner.workspaceId, task));
      await query(`INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,metadata) VALUES($1,$2,$3,'待补传原视频','pending','{"collectionFormat":"buyin-csv-v1","downloadStatus":"link_only","sourceUrl":"https://www.douyin.com/video/123"}')`, [source, owner.workspaceId, product]);
      await query('INSERT INTO video_favorites(workspace_id,user_id,material_id) VALUES($1,$2,$3)', [owner.workspaceId, owner.id, source]);
      await withTransaction(client => archiveMaterial(client, { workspaceId: owner.workspaceId, userId: owner.id, type: 'favorite', sourceId: source }, source));
      const pending = await job({ sourceId: source, attach: true });
      await call(owner, 'POST', pending.path, { ...confirmations, resourceId: ai.resourceId });
      const selected = await call(owner, 'GET', `resource-center/items/${ai.resourceId}`);
      assert.equal(selected.category, 'ai-video'); assert.equal(selected.generationTaskId, task);
      assert.ok(selected.sources.some((value: { type: string }) => value.type === 'generation'));
      assert.ok(selected.sources.some((value: { type: string }) => value.type === 'favorite'));
    });

    await t.test('browser picker previews real media and works above nested dialogs at desktop and mobile sizes', { skip: process.env.RESOURCE_REUSE_BROWSER_TEST !== '1' }, async () => {
      await app.listen({ port: 0, host: '127.0.0.1' });
      const api = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`, vite = 'http://127.0.0.1:5173';
      const artifacts = fileURLToPath(new URL('../artifacts/', import.meta.url)); await mkdir(artifacts, { recursive: true });
      const browser = await chromium.launch({ headless: true });
      try {
        for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
          const context = await browser.newContext({ viewport });
          await context.addCookies([{ name: 'ld_session', value: owner.token, url: vite, httpOnly: true, sameSite: 'Lax' }]);
          const page = await context.newPage(), errors: string[] = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith('/api/')) { const response = await route.fetch({ url: api + url.pathname + url.search }); await route.fulfill({ response }); return; }
            if (url.pathname === '/__resource-reuse-verification') {
              const fixture = fileURLToPath(new URL('./fixtures/resource-picker-preview.tsx', import.meta.url)).replaceAll('\\', '/');
              await route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module" src="/@fs/' + fixture + '"></script></html>' }); return;
            }
            await route.continue();
          });
          await page.goto(`${vite}/__resource-reuse-verification?sessionId=${session}`);
          await page.getByRole('button', { name: '打开图片选择' }).click();
          await page.getByRole('button', { name: '从资源中心选择' }).click();
          const dialog = page.getByRole('dialog', { name: '选择图片资源' }); await dialog.waitFor();
          await dialog.getByLabel('搜索资源').fill('可复用图片');
          await page.waitForResponse(response => response.url().includes('resource-center/items?') && new URL(response.url()).searchParams.get('q') === '可复用图片');
          await dialog.getByRole('button', { name: '预览：可复用图片', exact: true }).click();
          await page.waitForFunction(() => { const img = document.querySelector<HTMLImageElement>('.resource-picker-preview img'); return img?.complete && img.naturalWidth === 64; });
          assert.ok(await dialog.evaluate(element => element.getBoundingClientRect().right <= innerWidth));
          await page.screenshot({ path: join(artifacts, `resource-reuse-image-${viewport.width}.png`) });
          await dialog.getByLabel('选择：可复用图片', { exact: true }).check();
          await dialog.getByRole('button', { name: '使用所选资源' }).click();
          await page.getByTestId('resource-result').filter({ hasText: picture.id }).waitFor();
          await page.getByRole('button', { name: '关闭上层弹窗' }).click();
          await page.getByRole('button', { name: '打开视频选择' }).click();
          await page.getByRole('button', { name: '从资源中心选择' }).click();
          const videoDialog = page.getByRole('dialog', { name: '选择参考视频' }); await videoDialog.waitFor();
          await videoDialog.getByLabel('搜索资源').fill('可复用视频');
          await page.waitForResponse(response => response.url().includes('resource-center/items?') && new URL(response.url()).searchParams.get('q') === '可复用视频');
          await videoDialog.getByRole('button', { name: '预览：可复用视频', exact: true }).click();
          await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.resource-picker-preview video')?.videoWidth ?? 0) > 0);
          await videoDialog.getByLabel('选择：可复用视频', { exact: true }).check();
          assert.equal(await videoDialog.getByRole('button', { name: '使用所选资源' }).isEnabled(), false);
          await videoDialog.getByLabel('我确认拥有所选视频的使用权').check();
          await page.screenshot({ path: join(artifacts, `resource-reuse-video-${viewport.width}.png`) });
          await videoDialog.getByRole('button', { name: '使用所选资源' }).click();
          await page.getByTestId('resource-result').filter({ hasText: clip.id }).waitFor();
          assert.deepEqual(errors, []); await context.close();
        }
      } finally { await browser.close(); }
    });
    assert.equal(writes.mock.callCount(), 0);
  } finally {
    await app.close(); mock.restoreAll(); if (redis !== undefined) process.env.REDIS_URL = redis;
    await rm(directory, { recursive: true, force: true }); await dispose();
  }
});
