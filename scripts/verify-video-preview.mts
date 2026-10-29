import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { query, withTransaction, closeDatabase } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { renderProductVideo } from '../apps/server/src/infrastructure/media-renderer.ts';
import { syncProductVideoArchive } from '../apps/server/src/modules/product-video-archive.ts';
import { isManagedMinioProcess } from './local-minio-process.mjs';

// Real browser/storage verification, using only disposable records and synthetic media.
const origin = process.env.PREVIEW_VERIFY_WEB_URL || 'http://127.0.0.1:5173';
const workspaceId = randomUUID(), organizationId = randomUUID(), userId = randomUUID(), productId = randomUUID(), sourceId = randomUUID();
const storage = getObjectStorage();
const archiveMode = process.argv.includes('--archive');
const restartStorage = process.argv.includes('--restart-storage');
const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
let storageStopped = false;
let archiveRoot: string | undefined;
const browser = await chromium.launch({ headless: true });
let created = false;
try {
  await withTransaction(async (client) => {
    await client.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Disposable preview verification']);
    await client.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Disposable preview verification']);
    await client.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@preview-verification.invalid', '视频预览验证']);
    await client.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, workspaceId]);
    await client.query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [productId, workspaceId, '视频入库验证商品', JSON.stringify(archiveMode ? { collectionFormat: 'buyin-csv-v1', productId: '3815009478923911216' } : {})]);
    await client.query('INSERT INTO video_materials(id,workspace_id,product_id,title,creator_name,source_platform,views,duration_seconds,metadata) VALUES($1,$2,$3,$4,$5,$6,25000,3,$7::jsonb)', [sourceId, workspaceId, productId, '本地视频入库与小窗播放验证', '验证达人', '抖音', JSON.stringify({ sourceUrl: 'https://www.douyin.com/video/1234567890123456789', sourceVideoId: '1234567890123456789', sourceProductId: '3815009478923911216', productName: '视频入库验证商品', downloadStatus: 'link_only', collectionFormat: 'buyin-csv-v1', dataPeriod: '近30天' })]);
    await client.query('INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,$2,$3::jsonb)', [workspaceId, 'data-sources', JSON.stringify({ legacyVideoCatalogueEnabled: false })]);
  });
  created = true;
  const session = await createSession(userId, workspaceId);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([{ name: 'ld_session', value: session.token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(origin + '/video-materials');
  await page.getByTestId('video.preview.open.' + sourceId).waitFor();
  await page.getByTestId('video.preview.open.' + sourceId).click();
  await page.getByText('该素材尚未上传视频文件').waitFor();
  assert.equal(await page.locator('.floating-video-preview iframe').count(), 0);
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/video-preview-before-upload.png' });
  const media = await renderProductVideo({ scenes: [{ headline: 'Platform video preview', subline: 'Verified local upload', bullets: ['Product-linked media'], publishCopy: 'Synthetic verification' }], options: { seconds: 3, fps: 12, width: 360, height: 640 } });
  if (archiveMode) {
    archiveRoot = await mkdtemp(join(tmpdir(), 'longdao-archive-browser-'));
    const localRoot = join(archiveRoot, 'downloads');
    await mkdir(localRoot);
    await writeFile(join(localRoot, '1234567890123456789.mp4'), media.buffer);
    const archived = await syncProductVideoArchive({ workspaceId, userId, root: join(archiveRoot, 'archive'), localRoot, upload: true });
    assert.equal(archived.summary.uploaded, 1);
    assert.equal(archived.summary.failed, 0);
    await page.reload();
    await page.getByTestId('video.preview.open.' + sourceId).click();
  } else {
    await page.getByTestId('video.preview.upload.input').setInputFiles({ name: 'preview-verification.mp4', mimeType: 'video/mp4', buffer: media.buffer });
  }
  const player = page.getByTestId('video.preview.media');
  await player.waitFor({ timeout: 60000 });
  await page.waitForFunction(() => {
    const video = document.querySelector<HTMLVideoElement>('[data-testid="video.preview.media"]');
    return video && video.readyState >= 2 && video.videoWidth === 360 && video.videoHeight === 640;
  });
  await player.evaluate(async (video: HTMLVideoElement) => { video.currentTime = 0; await video.play(); });
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('video')?.currentTime ?? 0) > 0.4);
  assert.ok(page.url().endsWith('/video-materials'), 'Preview uploads must not navigate to fission');
  const saved = (await query<{ objectKey: string; metadata: any }>('SELECT a.object_key AS "objectKey",v.metadata FROM video_materials v JOIN assets a ON a.id=v.asset_id WHERE v.workspace_id=$1 AND (CASE WHEN $3::boolean THEN v.id::text=$2 ELSE v.metadata->>\'originalSourceId\'=$2 END)', [workspaceId, sourceId, archiveMode]))!.rows[0];
  assert.ok(saved.objectKey.startsWith(`${workspaceId}/products/${productId}/videos/`));
  assert.equal(saved.metadata.mediaValidated, true);
  await page.screenshot({ path: 'artifacts/video-preview-desktop.png' });
  await page.getByTestId('video.preview.minimize').click();
  assert.equal(await player.count(), 0);
  await page.getByTestId('video.preview.minimize').click();
  await player.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('video')?.readyState ?? 0) >= 2);
  const box = await page.getByRole('dialog').boundingBox();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844);
  const overflow = await page.getByRole('dialog').evaluate((element) => element.scrollWidth > element.clientWidth);
  assert.equal(overflow, false, 'Preview content must fit on mobile');
  await page.screenshot({ path: 'artifacts/video-preview-mobile.png' });
  if (restartStorage) {
    assert.equal(process.platform, 'win32');
    assert.equal(process.env.STORAGE_ENDPOINT, 'http://127.0.0.1:9000');
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $ErrorActionPreference="Stop"; $owner=(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 9000 -State Listen).OwningProcess; Get-CimInstance Win32_Process -Filter "ProcessId=$owner" | Select-Object ProcessId,ExecutablePath,CommandLine,@{Name="CreationTicks";Expression={$_.CreationDate.Ticks.ToString()}} | ConvertTo-Json -Compress'], { windowsHide: true });
    const current = JSON.parse(stdout.trim());
    assert.ok(isManagedMinioProcess(current, join(root, '.local/minio/minio.exe'), join(root, '.local/minio/data')), 'Refuse to interrupt unmanaged storage');
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference="Stop"; $p=Get-CimInstance Win32_Process -Filter "ProcessId=$env:LD_MINIO_PID"; if (!$p -or $p.ExecutablePath -ne $env:LD_MINIO_EXE -or $p.CommandLine -ne $env:LD_MINIO_COMMAND -or $p.CreationDate.Ticks.ToString() -ne $env:LD_MINIO_CREATED) { throw "Storage process changed" }; Stop-Process -Id $p.ProcessId -ErrorAction Stop'], {
      windowsHide: true, env: { ...process.env, LD_MINIO_PID: String(current.ProcessId), LD_MINIO_EXE: current.ExecutablePath,
        LD_MINIO_COMMAND: current.CommandLine, LD_MINIO_CREATED: current.CreationTicks },
    });
    storageStopped = true;
    const response = await context.request.post((process.env.PREVIEW_VERIFY_API_URL || 'http://127.0.0.1:4000') + '/api/v1/video-materials/preview', {
      data: { sourceId }, headers: { authorization: 'Bearer ' + session.token, origin }, timeout: 60000,
    });
    assert.equal(response.status(), 200, await response.text());
    const restored = (await response.json()).data;
    const playback = await fetch(restored.previewUrl, { headers: { Range: 'bytes=0-63' } });
    assert.equal(playback.status, 206);
    assert.deepEqual(Buffer.from(await playback.arrayBuffer()), media.buffer.subarray(0, 64));
    storageStopped = false;
  }
  await page.reload();
  if (archiveMode) {
    await page.waitForFunction((id) => {
      const image = document.querySelector<HTMLImageElement>('[data-testid="video.preview.open.' + id + '"] img');
      return image && image.complete && image.naturalWidth > 0;
    }, sourceId);
  }
  await page.getByTestId('video.preview.open.' + sourceId).click();
  await player.waitFor();
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('video')?.readyState ?? 0) >= 2);
  assert.equal(await page.locator('.download-panel').count(), 0);
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, mode: archiveMode ? 'bulk-archive-original-card' : 'preview-upload', viewportChecks: ['1440x1000', '390x844'], media: { width: 360, height: 640, seconds: 3 }, checks: ['real-upload', 'product-archive', 'actual-playback', 'minimize', 'refresh-persistence', ...(archiveMode ? ['cover-after-refresh'] : []), ...(restartStorage ? ['storage-stop-automatic-recovery', 'original-bytes-preserved'] : []), 'no-fission-navigation', 'no-page-errors'] }, null, 2));
} finally {
  await browser.close();
  if (storageStopped) await run(process.execPath, [join(root, 'scripts/ensure-local-minio.mjs'), '--repair-managed'], { windowsHide: true });
  if (created) {
    const objects = await query<{ bucket: string; objectKey: string }>('SELECT bucket,object_key AS "objectKey" FROM assets WHERE workspace_id=$1 UNION SELECT bucket,object_key AS "objectKey" FROM video_download_jobs WHERE workspace_id=$1 AND bucket IS NOT NULL AND object_key IS NOT NULL', [workspaceId]);
    for (const object of objects?.rows ?? []) await storage.deleteObject(object.bucket, object.objectKey);
    await withTransaction(async (client) => {
      for (const table of ['video_download_jobs', 'video_download_batches', 'audit_logs', 'video_materials', 'assets', 'products', 'workspace_settings', 'sessions', 'memberships']) await client.query('DELETE FROM ' + table + ' WHERE workspace_id=$1', [workspaceId]);
      await client.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
      await client.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
      await client.query('DELETE FROM users WHERE id=$1', [userId]);
    });
  }
  await closeDatabase();
  if (archiveRoot) await rm(archiveRoot, { recursive: true, force: true });
}
