import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, lstat, mkdir, open, readFile, realpath, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
// @ts-expect-error Local env loader is JavaScript.
import { loadLocalEnv } from './load-local-env.mjs';
import { closeDatabase, query } from '../apps/server/src/infrastructure/postgres.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { inspectVideoFile, MAX_POSTER_BYTES, MAX_VIDEO_BYTES } from '../apps/server/src/infrastructure/video-ingest.js';
import { archiveChild, loadArchiveCatalogue, type ArchiveProduct, type ArchiveVideo } from '../apps/server/src/modules/product-video-archive.js';
import { importArchivedSourceVideo } from '../apps/server/src/modules/video-download-service.js';

await loadLocalEnv();
const option = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const workspace = option('--workspace') ?? '';
const user = option('--user') ?? '';
if (!/^[0-9a-f-]{36}$/i.test(workspace) || !/^[0-9a-f-]{36}$/i.test(user) || !process.argv.includes('--confirm-rights')) throw new Error('需要 --workspace、--user 和 --confirm-rights');
const concurrency = Number(option('--concurrency') ?? 4);
if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 6) throw new Error('--concurrency 必须为 1 到 6');
const limit = option('--limit') ? Number(option('--limit')) : Infinity;
if (!(limit > 0) || (Number.isFinite(limit) && !Number.isSafeInteger(limit))) throw new Error('--limit 必须为正整数');
const root = resolve(option('--root') ?? join(homedir(), 'Videos', '智能带货平台', 'product-videos', workspace));
const legacyRoot = resolve('incoming/product-videos', workspace);
const baseline = option('--baseline');
if (process.argv.includes('--baseline') && !baseline) throw new Error('--baseline 需要核验快照路径');
const reportRoot = resolve('.local/bulk-product-videos', workspace);
const python = resolve('.local/douyin-downloader-upstream/.venv/Scripts/python.exe');
const downloaderRoot = resolve('.local/douyin-downloader-upstream');
const storage = getObjectStorage();
const GiB = 1024 ** 3;
let stopped = false;
let diskBlocked = false;
let accessBlocked = false;
let consecutiveDownloadFailures = 0;
let finished = false;
let verificationFailed = false;
const startedAt = new Date().toISOString();
let lockOwned = false;
let checkpointQueue: Promise<void> = Promise.resolve();
let eventQueue: Promise<void> = Promise.resolve();
const states = new Map<string, State>();
let products: ArchiveProduct[] = [];
const active = new Set<string>();

type State = { sourceId: string; productId: string; videoId: string; title: string; sourceUrl: string; status: 'pending' | 'downloading' | 'uploading' | 'completed' | 'failed'; attempts: number; file?: string; coverFile?: string; assetId?: string; byteSize?: number; error?: string; errorCode?: string; diagnostics?: Record<string, unknown>; updatedAt?: string };
type Receipt = { assetId: string | null; videoBucket: string | null; videoKey: string | null; coverBucket: string | null; coverKey: string | null };
const receipts = new Map<string, Receipt>();
async function atomicWrite(path: string, content: string | Buffer) {
  await mkdir(dirname(path), { recursive: true });
  const temp = join(dirname(path), '.' + basename(path) + '.' + randomUUID() + '.tmp');
  try { await writeFile(temp, content, { flag: 'wx' }); await rename(temp, path); }
  finally { await rm(temp, { force: true }); }
}
async function regular(path: string, max: number) {
  const s = await lstat(path).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
  if (!s) return false;
  if (!s.isFile() || s.isSymbolicLink() || !s.size || s.size > max) throw new Error('归档文件不是有效普通文件: ' + path);
  return true;
}
async function folderFor(base: string, productId: string) {
  const folder = archiveChild(base, productId);
  await mkdir(folder, { recursive: true });
  if (relative(await realpath(base), await realpath(folder)) !== productId) throw new Error('商品目录不能链接到归档目录以外的位置');
  return folder;
}
function summary() {
  const values = [...states.values()];
  return { products: products.length, productsWithVideos: products.filter(p => p.videos.length).length, total: values.length,
    completed: values.filter(s => s.status === 'completed').length, failed: values.filter(s => s.status === 'failed').length,
    pending: values.filter(s => s.status === 'pending').length, active: active.size,
    completedProducts: products.filter(p => p.videos.length && p.videos.every(v => states.get(v.sourceId)?.status === 'completed')).length,
    archivedBytes: values.filter(s => s.status === 'completed').reduce((n, s) => n + (s.byteSize ?? 0), 0) };
}
function checkpoint() {
  const data = { format: 'bulk-product-video-progress-v1', workspaceId: workspace, startedAt, updatedAt: new Date().toISOString(), pid: process.pid,
    status: finished ? (verificationFailed ? 'verification-failed' : diskBlocked ? 'disk-space-required' : accessBlocked ? 'download-access-required' : stopped ? 'stopped' : summary().pending ? 'partial' : summary().failed ? 'finished-with-failures' : 'completed') : 'running',
    root, legacyRoot, concurrency, consecutiveDownloadFailures, summary: summary(), states: [...states.values()] };
  const body = JSON.stringify(data, null, 2);
  checkpointQueue = checkpointQueue.then(() => atomicWrite(join(reportRoot, 'progress.json'), body));
  return checkpointQueue;
}
function event(state: State) {
  state.updatedAt = new Date().toISOString();
  const line = JSON.stringify({ ...state }) + '\n';
  eventQueue = eventQueue.then(() => appendFile(join(reportRoot, 'events.jsonl'), line));
  console.log(state.updatedAt + ' ' + state.productId + '/' + state.videoId + ' ' + state.status + (state.error ? ' ' + state.error : '') + ' ' + JSON.stringify(summary()));
  return eventQueue;
}
async function productManifest(product: ArchiveProduct) {
  const byRoot = new Set(product.videos.map(v => states.get(v.sourceId)?.file).filter((p): p is string => !!p).map(p => dirname(dirname(p))));
  if (!byRoot.size) byRoot.add(root);
  for (const base of byRoot) {
    const folder = await folderFor(base, product.sourceProductId);
    await atomicWrite(join(folder, 'manifest.json'), JSON.stringify({ format: 'product-video-archive-v1', workspaceId: workspace,
      productId: product.productId, sourceProductId: product.sourceProductId, title: product.title, category: product.category,
      videos: product.videos.map(v => ({ ...v, ...states.get(v.sourceId) })) }, null, 2));
    await atomicWrite(join(folder, 'links.txt'), product.videos.map(v => v.sourceUrl).join('\n') + '\n');
  }
}
const manifests = new Map<string, Promise<void>>();
function saveProduct(product: ArchiveProduct) {
  const next = (manifests.get(product.productId) ?? Promise.resolve()).then(() => productManifest(product));
  manifests.set(product.productId, next);
  return next;
}
async function checkDisk() {
  const [archiveDisk, objectDisk] = await Promise.all([statfs(root), statfs(legacyRoot)]);
  const archiveFree = archiveDisk.bavail * archiveDisk.bsize;
  const objectFree = objectDisk.bavail * objectDisk.bsize;
  // Leave space for the OS and all in-flight uploads, including temporary copies.
  if (archiveFree < 3 * GiB + concurrency * MAX_VIDEO_BYTES || objectFree < 2 * GiB + concurrency * MAX_VIDEO_BYTES) {
    diskBlocked = true; stopped = true;
    throw new Error('磁盘空间达到保留底线，已停止领取新视频。归档盘剩余 ' + (archiveFree / GiB).toFixed(2) + ' GiB，平台存储盘剩余 ' + (objectFree / GiB).toFixed(2) + ' GiB');
  }
}
function runBridge(url: string, staging: string, worker: number): Promise<any> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(python, [resolve('scripts/douyin-downloader-bridge.py'), '--downloader-root', downloaderRoot, '--url', url, '--output-dir', staging], {
      windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', DOUYIN_PROFILE: join(reportRoot, 'browser-worker-' + worker) },
    });
    let output = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else child.kill('SIGKILL');
    }, 180_000);
    child.stdout?.on('data', b => { output = (output + b.toString()).slice(-1_000_000); });
    child.stderr?.on('data', b => { stderr = (stderr + b.toString()).slice(-2000); });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) return reject(Object.assign(new Error('下载超时（180秒）'), { code: 'page_timeout' }));
      const line = output.split(/\r?\n/u).reverse().find(x => x.startsWith('__DOUYIN_RESULT__'));
      if (!line) return reject(new Error('下载器没有返回结果（' + code + '）' + stderr.slice(-500)));
      try { resolveResult(JSON.parse(line.slice('__DOUYIN_RESULT__'.length))); } catch { reject(new Error('下载器结果不是有效 JSON')); }
    });
  });
}
async function processVideo(product: ArchiveProduct, video: ArchiveVideo, worker: number) {
  const state = states.get(video.sourceId)!;
  delete state.errorCode; delete state.diagnostics;
  active.add(video.sourceId);
  const staging = archiveChild(root, '.staging', video.videoId + '-' + randomUUID());
  try {
    let file: string | undefined;
    for (const candidateRoot of [...new Set([state.file ? dirname(dirname(state.file)) : root, legacyRoot, root])]) {
      // Only the configured roots are trusted when resuming a journal.
      if (candidateRoot !== root && candidateRoot !== legacyRoot) continue;
      const candidate = archiveChild(candidateRoot, product.sourceProductId, video.videoId + '.mp4');
      if (await regular(candidate, MAX_VIDEO_BYTES)) { await folderFor(candidateRoot, product.sourceProductId); file = candidate; break; }
    }
    const receipt = receipts.get(video.sourceId);
    if (file && receipt?.assetId && receipt.videoBucket && receipt.videoKey && receipt.coverBucket && receipt.coverKey &&
        await storage.headObject(receipt.videoBucket, receipt.videoKey) && await storage.headObject(receipt.coverBucket, receipt.coverKey)) {
      const cover = file.replace(/\.mp4$/u, '.jpg');
      if (!await regular(cover, MAX_POSTER_BYTES)) await atomicWrite(cover, await storage.readObject(receipt.coverBucket, receipt.coverKey, MAX_POSTER_BYTES));
      state.file = file; state.coverFile = cover; state.assetId = receipt.assetId; state.byteSize = (await lstat(file)).size;
      state.status = 'completed'; delete state.error;
    } else {
      await checkDisk();
      state.attempts++;
      if (!file) {
        await folderFor(root, product.sourceProductId);
        file = archiveChild(root, product.sourceProductId, video.videoId + '.mp4');
        state.status = 'downloading'; await event(state);
        await mkdir(staging, { recursive: true });
        const result = await runBridge(video.sourceUrl, staging, worker);
        state.diagnostics = result.diagnostics;
        if (!result.ok) {
          state.errorCode = result.error_code || 'download_failed';
          throw new Error(result.error || '下载器未生成视频');
        }
        delete state.errorCode;
        if (result.type !== 'video' || result.aweme_id !== video.videoId || !result.file_path) {
          state.errorCode = 'content_id_mismatch';
          throw new Error('下载内容与视频 ID 不一致');
        }
        const source = resolve(result.file_path), child = relative(staging, source);
        if (!child || child.startsWith('..') || isAbsolute(child) || !await regular(source, MAX_VIDEO_BYTES)) throw new Error('下载文件不在暂存目录内或不是有效视频文件');
        // Upload performs a second independent media inspection and checksum verification.
        const inspected = await inspectVideoFile(await readFile(source));
        await atomicWrite(file, inspected.buffer);
      }
      state.file = file; state.status = 'uploading'; await event(state);
      const result = await importArchivedSourceVideo(workspace, user, video.sourceId, await readFile(file));
      const cover = (await query<{ bucket: string; objectKey: string }>(
        "SELECT a.bucket,a.object_key AS \"objectKey\" FROM video_materials v JOIN assets a ON a.id::text=v.metadata->>'coverAssetId' AND a.workspace_id=v.workspace_id WHERE v.workspace_id=$1 AND v.id=$2 AND a.status='ready' AND a.deleted_at IS NULL AND a.source_asset_id=v.asset_id", [workspace, video.sourceId]))?.rows[0];
      if (!cover || !await storage.headObject(cover.bucket, cover.objectKey)) throw new Error('上传完成但未取得有效封面');
      const coverFile = file.replace(/\.mp4$/u, '.jpg');
      await atomicWrite(coverFile, await storage.readObject(cover.bucket, cover.objectKey, MAX_POSTER_BYTES));
      state.coverFile = coverFile; state.assetId = result.assetId; state.byteSize = (await lstat(file)).size;
      state.status = 'completed'; delete state.error;
    }
  } catch (e) {
    state.status = diskBlocked && !state.attempts ? 'pending' : 'failed';
    if (!state.errorCode && e instanceof Error && 'code' in e && e.code === 'page_timeout') state.errorCode = 'page_timeout';
    state.error = (e instanceof Error ? e.message : String(e)).slice(0, 1200);
  } finally {
    if (state.status === 'completed') {
      consecutiveDownloadFailures = 0;
      delete state.errorCode;
    } else if (state.status === 'failed' && ['video_address_missing', 'target_redirect', 'content_id_mismatch', 'proxy_connection_failed', 'page_timeout', 'verification_required'].includes(state.errorCode ?? '')) {
      consecutiveDownloadFailures++;
      if (state.errorCode === 'verification_required' || consecutiveDownloadFailures >= 12) {
        accessBlocked = true; stopped = true;
        console.error('下载访问状态异常，停止领取新任务并保留剩余队列。请先核对诊断信息后再恢复。');
      }
    } else {
      consecutiveDownloadFailures = 0;
    }
    // staging is a freshly generated child of root, never a path returned by the downloader.
    await rm(staging, { recursive: true, force: true });
    active.delete(video.sourceId);
    await event(state);
    await saveProduct(product);
    await checkpoint();
  }
}
async function main() {
  await mkdir(root, { recursive: true }); await mkdir(legacyRoot, { recursive: true }); await mkdir(reportRoot, { recursive: true });
  const lock = join(reportRoot, 'runner.lock');
  try {
    const old = JSON.parse(await readFile(lock, 'utf8'));
    try { process.kill(old.pid, 0); throw new Error('已有批处理正在运行，PID ' + old.pid); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; }
    await rm(lock);
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const handle = await open(lock, 'wx'); lockOwned = true;
  await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt })); await handle.close();
  products = await loadArchiveCatalogue(workspace);
  const selected = process.argv.flatMap((s, i) => s === '--product' ? [process.argv[i + 1]] : []);
  if (selected.length) { products = products.filter(p => selected.includes(p.sourceProductId)); if (products.length !== new Set(selected).size) throw new Error('商品 ID 不存在'); }
  let prior: any;
  try { prior = JSON.parse(await readFile(join(reportRoot, 'progress.json'), 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const recovered = new Map<string, State>((prior?.states ?? []).map((s: State) => [s.sourceId, s]));
  // The append-only journal recovers the latest per-video result even if the last checkpoint was interrupted.
  if (existsSync(join(reportRoot, 'events.jsonl'))) {
    for (const line of (await readFile(join(reportRoot, 'events.jsonl'), 'utf8')).split('\n')) {
      try { const s = JSON.parse(line); if (typeof s.sourceId === 'string') recovered.set(s.sourceId, s); } catch { /* Ignore only an incomplete final journal line. */ }
    }
  }
  for (const product of products) for (const video of product.videos) {
    const old = recovered.get(video.sourceId);
    states.set(video.sourceId, { sourceId: video.sourceId, productId: product.sourceProductId, videoId: video.videoId, title: video.title,
      sourceUrl: video.sourceUrl, status: 'pending', attempts: old?.attempts ?? 0, file: old?.file });
  }
  const existing = await query<Receipt & { sourceId: string }>(
    "SELECT v.id AS \"sourceId\",v.asset_id AS \"assetId\",a.bucket AS \"videoBucket\",a.object_key AS \"videoKey\",c.bucket AS \"coverBucket\",c.object_key AS \"coverKey\" FROM video_materials v LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id AND a.status='ready' AND a.deleted_at IS NULL LEFT JOIN assets c ON c.id::text=v.metadata->>'coverAssetId' AND c.workspace_id=v.workspace_id AND c.source_asset_id=v.asset_id AND c.status='ready' AND c.deleted_at IS NULL WHERE v.workspace_id=$1 AND v.metadata->>'collectionFormat'='buyin-csv-v1' AND v.metadata->>'archivedAt' IS NULL", [workspace]);
  for (const row of existing?.rows ?? []) receipts.set(row.sourceId, row);
  await atomicWrite(join(legacyRoot, 'archive-locations.json'), JSON.stringify({ workspaceId: workspace, archiveRoots: [legacyRoot, root], progressFile: join(reportRoot, 'progress.json'), products: products.map(p => ({ productId: p.sourceProductId, title: p.title, defaultFolder: join(p.videos.every(v => receipts.get(v.sourceId)?.assetId && existsSync(join(legacyRoot, p.sourceProductId, v.videoId + '.mp4'))) ? legacyRoot : root, p.sourceProductId) })) }, null, 2));
  await checkpoint();
  const timer = setInterval(() => { void checkpoint().catch(e => { console.error(e); stopped = true; }); }, 30_000);
  try {
    const tasks = products.flatMap(product => product.videos.map(video => ({ product, video })));
    let cursor = 0, claims = 0;
    async function worker(id: number) {
      while (!stopped && cursor < tasks.length && claims < limit) {
        if (existsSync(join(reportRoot, 'stop'))) { stopped = true; break; }
        const task = tasks[cursor++]!; claims++;
        await processVideo(task.product, task.video, id);
      }
    }
    await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
    // Retry failed links once after all other links, avoiding a single bad video blocking its product.
    if (!stopped && !Number.isFinite(limit)) {
      const retry = tasks.filter(t => states.get(t.video.sourceId)?.status === 'failed');
      cursor = 0;
      await Promise.all(Array.from({ length: concurrency }, async (_, id) => {
        while (!stopped && cursor < retry.length) { if (existsSync(join(reportRoot, 'stop'))) { stopped = true; break; } const task = retry[cursor++]!; await processVideo(task.product, task.video, id); }
      }));
    }
  } finally { clearInterval(timer); }
  if (!stopped && !Number.isFinite(limit)) {
    console.log('正在核验全部已完成的视频、封面、商品关联和原采集指标');
    await checkpoint();
    try {
      await new Promise<void>((resolveResult, reject) => {
        const verifier = spawn(process.execPath, ['--import', './scripts/register-runtime-config.mjs', '--import', 'tsx', 'scripts/verify-bulk-product-videos.mts', ...(baseline ? ['--baseline', baseline] : [])], { windowsHide: true, stdio: 'inherit' });
        verifier.on('error', reject);
        verifier.on('close', code => code === 0 ? resolveResult() : reject(new Error('最终核验失败，退出码 ' + code)));
      });
    } catch (e) { verificationFailed = true; console.error(e); }
  }
  finished = true; await checkpoint();
  await atomicWrite(join(reportRoot, 'failed-links.json'), JSON.stringify([...states.values()].filter(s => s.status === 'failed'), null, 2));
  console.log('FINAL ' + JSON.stringify({ ...summary(), diskBlocked, accessBlocked, stopped, progressFile: join(reportRoot, 'progress.json') }));
  if (verificationFailed || stopped || summary().failed || summary().pending) process.exitCode = 1;
}
process.on('SIGINT', () => { stopped = true; });
process.on('SIGTERM', () => { stopped = true; });
try { await main(); }
catch (e) { finished = true; console.error(e); if (products.length) await checkpoint().catch(() => {}); process.exitCode = 1; }
finally { await eventQueue; await checkpointQueue; if (lockOwned) await rm(join(reportRoot, 'runner.lock'), { force: true }); await closeDatabase(); }
