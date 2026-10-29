import { randomUUID } from 'node:crypto';
import { mkdir, lstat, readdir, readFile, writeFile, rename, realpath, stat, rm } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { query } from '../infrastructure/postgres.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { MAX_POSTER_BYTES, MAX_VIDEO_BYTES, inspectVideoFile } from '../infrastructure/video-ingest.js';
import { createDysyncClient, type DysyncVideo } from '../infrastructure/dysync-client.js';
import { downloadResolvedVideo } from '../infrastructure/video-resolver.js';
import { importArchivedSourceVideo } from './video-download-service.js';

export type ArchiveVideo = { sourceId: string; videoId: string; title: string; sourceUrl: string; assetId: string | null };
export type ArchiveProduct = { productId: string; sourceProductId: string; title: string; category: string; videos: ArchiveVideo[] };
export type ArchiveStatus = { sourceId: string; videoId: string; status: 'missing' | 'local' | 'uploaded' | 'failed' | 'deferred'; file: string; error?: string; assetId?: string; coverFile?: string };
const mediaExtensions = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const sourceIdPattern = /^\d{10,25}$/;

export function archiveChild(root: string, ...parts: string[]) {
  const target = resolve(root, ...parts);
  const child = relative(resolve(root), target);
  if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('归档路径必须在目标目录内');
  return target;
}

export async function loadArchiveCatalogue(workspaceId: string): Promise<ArchiveProduct[]> {
  const products = await query<{ productId: string; sourceProductId: string; title: string; category: string }>(
    `SELECT id AS "productId",metadata->>'productId' AS "sourceProductId",title,
      COALESCE(NULLIF(category_path[1],''),metadata->'rawCollection'->>'category',metadata->>'industry','') AS category FROM products
      WHERE workspace_id=$1 AND status='active' AND metadata->>'collectionFormat'='buyin-csv-v1'
      ORDER BY metadata->>'productId'`, [workspaceId],
  );
  if (!products?.rows.length) throw new Error('此工作空间没有已导入的百应 CSV 商品');
  const videos = await query<ArchiveVideo & { productId: string; sourceProductId: string }>(
    `SELECT id AS "sourceId",product_id AS "productId",metadata->>'sourceProductId' AS "sourceProductId",
      metadata->>'sourceVideoId' AS "videoId",title,metadata->>'sourceUrl' AS "sourceUrl",asset_id AS "assetId"
      FROM video_materials WHERE workspace_id=$1 AND metadata->>'collectionFormat'='buyin-csv-v1'
      AND metadata->>'archivedAt' IS NULL ORDER BY product_id,metadata->>'sourceVideoId'`, [workspaceId],
  );
  const catalogue = products.rows.map(product => ({ ...product, videos: [] as ArchiveVideo[] }));
  const byId = new Map(catalogue.map(product => [product.productId, product]));
  for (const product of catalogue) if (!sourceIdPattern.test(product.sourceProductId)) throw new Error('商品来源 ID 无效，停止归档');
  const seen = new Set<string>();
  for (const video of videos?.rows ?? []) {
    const product = byId.get(video.productId);
    if (!product || product.sourceProductId !== video.sourceProductId || !sourceIdPattern.test(video.videoId)) {
      throw new Error(`视频与有效商品关联不一致：${video.sourceId}`);
    }
    if (video.sourceUrl !== `https://www.douyin.com/video/${video.videoId}`) throw new Error(`视频链接和 ID 不一致：${video.sourceId}`);
    const pair = `${product.productId}:${video.videoId}`;
    if (seen.has(pair)) throw new Error(`重复商品视频关联：${pair}`);
    seen.add(pair);
    product.videos.push(video);
  }
  return catalogue;
}

async function atomicWrite(path: string, content: string | Buffer) {
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { flag: 'wx' });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

async function fileBytes(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || !info.size || info.size > MAX_VIDEO_BYTES) throw new Error('视频必须是 250MB 以内的非空本地普通文件');
  const data = await readFile(path);
  if (data.length !== info.size || data.length > MAX_VIDEO_BYTES) throw new Error('本地视频读取不完整或超过大小限制');
  return data;
}

export async function scanLocalVideos(root: string): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const resolved = await realpath(root);
  let visited = 0;
  async function visit(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (++visited > 100000) throw new Error('本地扫描超过十万项，请指定更精确的视频目录');
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && mediaExtensions.has(extname(entry.name).toLowerCase())) {
        const videoId = basename(entry.name, extname(entry.name));
        // dysync's default naming is the exact aweme_id; titles are not identities.
        if (!sourceIdPattern.test(videoId)) continue;
        result.set(videoId, [...(result.get(videoId) ?? []), path]);
      }
    }
  }
  await visit(resolved);
  return result;
}

export function selectLocalVideo(paths: string[] | undefined) {
  const unique = [...new Set(paths ?? [])];
  if (unique.length > 1) throw new Error('同一视频 ID 对应多个本地文件，请保留一个明确版本后重试');
  return unique[0];
}

export type ArchiveOptions = {
  workspaceId: string; root: string; prepare?: boolean; localRoot?: string; dysyncUrl?: string;
  download?: boolean; upload?: boolean; userId?: string; limit?: number; productIds?: string[];
  onProgress?: (message: string) => void;
};

export async function syncProductVideoArchive(options: ArchiveOptions) {
  if (options.upload && !options.userId) throw new Error('上传需要显式提供 --user 操作人 UUID');
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) throw new Error('--limit 必须是正整数');
  let products = await loadArchiveCatalogue(options.workspaceId);
  if (options.productIds?.length) {
    const wanted = new Set(options.productIds);
    products = products.filter(product => wanted.has(product.sourceProductId));
    if (products.length !== wanted.size) throw new Error('指定的商品 ID 不在当前采集结果中');
  }
  const totalVideos = products.reduce((sum, product) => sum + product.videos.length, 0);
  const summary = { products: products.length, videos: totalVideos, uniqueVideos: new Set(products.flatMap(product => product.videos.map(video => video.videoId))).size,
    local: 0, uploaded: 0, reused: 0, missing: 0, failed: 0, deferred: 0 };
  const mutates = Boolean(options.prepare || options.localRoot || options.dysyncUrl || options.download || options.upload);
  if (!mutates) return { dryRun: true, root: resolve(options.root), summary };
  const root = resolve(options.root);
  await mkdir(root, { recursive: true });
  const realRoot = await realpath(root);
  const local = options.localRoot ? await scanLocalVideos(options.localRoot) : new Map<string, string[]>();
  const dysync = options.dysyncUrl ? createDysyncClient(options.dysyncUrl, process.env.DYSYNC_TOKEN) : undefined;
  const remote = new Map<string, DysyncVideo[]>();
  if (dysync) for (const video of await dysync.list()) remote.set(video.awemeId, [...(remote.get(video.awemeId) ?? []), video]);
  const statuses: ArchiveStatus[] = [];
  const archivedFiles = new Map<string, string>();
  let processed = 0;
  let scanned = 0;
  for (const product of products) {
    const folder = archiveChild(root, product.sourceProductId);
    await mkdir(folder, { recursive: true });
    if (relative(realRoot, await realpath(folder)) !== product.sourceProductId) throw new Error('商品目录不能链接到归档目录以外的位置');
    const productStatuses: ArchiveStatus[] = [];
    for (const video of product.videos) {
      scanned++;
      const file = archiveChild(root, product.sourceProductId, video.videoId + '.mp4');
      const state: ArchiveStatus = { sourceId: video.sourceId, videoId: video.videoId, file: relative(root, file).replaceAll('\\', '/'), status: 'missing' };
      productStatuses.push(state); statuses.push(state);
      if (options.limit && processed >= options.limit) { state.status = 'deferred'; summary.deferred++; continue; }
      processed++;
      try {
        let exists = false;
        try {
          const info = await lstat(file);
          if (!info.isFile() || info.isSymbolicLink()) throw new Error('归档视频路径不是普通文件');
          exists = true;
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        const reusedLocal = exists;
        if (exists) {
          // Stored MP4s are inspected again when uploading, not trusted by filename.
          const size = (await stat(file)).size;
          if (!size || size > MAX_VIDEO_BYTES) throw new Error('归档视频为空或超过 250MB');
        } else {
          const localPath = archivedFiles.get(video.videoId) ?? selectLocalVideo(local.get(video.videoId));
          let data: Buffer | undefined;
          if (localPath) data = await fileBytes(localPath);
          else if (dysync && remote.has(video.videoId)) {
            const candidates = remote.get(video.videoId)!;
            if (candidates.length !== 1) throw new Error('dysync 中同一视频 ID 有多个版本，请改用明确的本地文件');
            data = await dysync.download(candidates[0]);
          } else if (options.download) data = await downloadResolvedVideo(video.sourceUrl);
          if (data) {
            const inspected = await inspectVideoFile(data);
            await atomicWrite(file, inspected.buffer);
            exists = true;
          }
        }
        if (!exists) { summary.missing++; continue; }
        archivedFiles.set(video.videoId, file);
        state.status = 'local'; summary.local++;
        if (options.upload) {
          const result = await importArchivedSourceVideo(options.workspaceId, options.userId!, video.sourceId, await fileBytes(file));
          state.status = 'uploaded'; state.assetId = result.assetId;
          const poster = (await query<{bucket:string;objectKey:string}>(            `SELECT a.bucket,a.object_key AS "objectKey" FROM video_materials v JOIN assets a ON a.id::text=v.metadata->>'coverAssetId' AND a.workspace_id=v.workspace_id WHERE v.workspace_id=$1 AND v.id=$2 AND a.status='ready' AND a.deleted_at IS NULL`,[options.workspaceId,video.sourceId]))?.rows[0];
          if(poster){
            const coverFile=archiveChild(root,product.sourceProductId,video.videoId+'.jpg');
            await atomicWrite(coverFile,await getObjectStorage().readObject(poster.bucket,poster.objectKey,MAX_POSTER_BYTES));
            state.coverFile=relative(root,coverFile).replaceAll('\\','/');
          }
          if (result.reused) { summary.reused++; if (reusedLocal) processed--; } else summary.uploaded++;
        } else if (reusedLocal) processed--;
      } catch (error) {
        state.status = 'failed'; state.error = error instanceof Error ? error.message : '视频归档失败'; summary.failed++;
      }
      options.onProgress?.(`${scanned}/${totalVideos} ${product.sourceProductId}/${video.videoId}: ${state.status}${state.error ? ' - ' + state.error : ''}`);
    }
    await atomicWrite(join(folder, 'manifest.json'), JSON.stringify({ format: 'product-video-archive-v1', workspaceId: options.workspaceId, productId: product.productId,
      sourceProductId: product.sourceProductId, title: product.title, category: product.category,
      videos: product.videos.map((video, index) => ({ ...video, ...productStatuses[index] })) }, null, 2));
    await atomicWrite(join(folder, 'links.txt'), product.videos.map(video => video.sourceUrl).join('\n') + (product.videos.length ? '\n' : ''));
  }
  const report = { format: 'product-video-archive-v1', updatedAt: new Date().toISOString(), workspaceId: options.workspaceId, root, summary,
    products: products.map(product => ({ ...product, folder: product.sourceProductId, videos: undefined, videoCount: product.videos.length })), statuses };
  await atomicWrite(join(root, 'archive.json'), JSON.stringify(report, null, 2));
  await atomicWrite(join(root, 'download-links.txt'), [...new Set(products.flatMap(product => product.videos.map(video => video.sourceUrl)))].join('\n') + '\n');
  return { dryRun: false, root, summary };
}
