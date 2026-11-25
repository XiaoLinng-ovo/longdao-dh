/** Read-only by default. Reports actual stored bytes, not download queue counts. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, statfs, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { query, closeDatabase } from '../apps/server/src/infrastructure/postgres.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { MAX_VIDEO_BYTES } from '../apps/server/src/infrastructure/video-ingest.js';
import { loadArchiveCatalogue, scanLocalVideos, selectLocalVideo } from '../apps/server/src/modules/product-video-archive.js';
import { importArchivedSourceVideo } from '../apps/server/src/modules/video-download-service.js';

const option = (name: string) => process.argv[process.argv.indexOf(name) + 1];
const workspace = process.argv.includes('--workspace') ? option('--workspace') : undefined;
const user = process.argv.includes('--user') ? option('--user') : undefined;
const repair = process.argv.includes('--repair');
const verify = process.argv.includes('--verify-bytes');
const output = resolve(process.argv.includes('--output') ? option('--output') : '.local/product-media-audit.json');
if (!workspace || !/^[a-f0-9-]{36}$/i.test(workspace)) throw new Error('--workspace UUID required');
if (repair && (!user || !/^[a-f0-9-]{36}$/i.test(user))) throw new Error('--repair requires --user UUID');
const roots = process.argv.flatMap((arg, i) => arg === '--local-root' ? [resolve(process.argv[i + 1]!)] : []);
const storage = getObjectStorage();
const repairs: unknown[] = [];
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const present = (value: unknown) => value !== undefined && value !== null && value !== '';

async function audit() {
  const catalogue = await loadArchiveCatalogue(workspace!);
  if (process.argv.includes('--expected-products') && catalogue.length !== Number(option('--expected-products'))) {
    throw new Error('Product scope changed; refusing repair');
  }
  const local = new Map<string, string[]>();
  for (const root of roots) {
    try { for (const [id, files] of await scanLocalVideos(root)) local.set(id, [...new Set([...(local.get(id) ?? []), ...files])]); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const products = [];
  for (const product of catalogue) {
    const metadata = (await query<{ metadata: Record<string, any> }>('SELECT metadata FROM products WHERE workspace_id=$1 AND id=$2', [workspace, product.productId]))!.rows[0].metadata;
    const fields = ['productId', 'imageUrl', 'price', 'commissionRate', 'productUrl', 'csvPeriods'];
    const videos = [];
    for (const video of product.videos) {
      const row = (await query<any>(`SELECT v.metadata, a.bucket,a.object_key AS "objectKey",a.byte_size AS "byteSize",a.checksum,a.status,a.deleted_at AS "deletedAt",a.mime_type AS "mimeType",
        c.bucket AS "coverBucket",c.object_key AS "coverKey",c.status AS "coverStatus",c.deleted_at AS "coverDeletedAt"
        FROM video_materials v LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
        LEFT JOIN assets c ON c.id::text=v.metadata->>'coverAssetId' AND c.workspace_id=v.workspace_id
        WHERE v.workspace_id=$1 AND v.id=$2`, [workspace, video.sourceId]))!.rows[0];
      let stored = Boolean(row.status === 'ready' && !row.deletedAt && Number(row.byteSize) > 0 && row.mimeType?.startsWith('video/') && await storage.checkObject(row.bucket, row.objectKey));
      const cover = Boolean(row.coverStatus === 'ready' && !row.coverDeletedAt && await storage.checkObject(row.coverBucket, row.coverKey));
      let bytes: Buffer | undefined;
      let integrity: string | undefined;
      if (stored && verify) {
        bytes = await storage.readObject(row.bucket, row.objectKey, MAX_VIDEO_BYTES);
        integrity = bytes.length !== Number(row.byteSize) ? 'size-mismatch' : row.checksum && hash(bytes) !== row.checksum ? 'checksum-mismatch' : row.checksum ? 'sha256-ok' : 'size-only';
        if (integrity.endsWith('mismatch')) stored = false;
      }
      const files = local.get(video.videoId) ?? [];
      if (repair && ((!cover && stored) || (!stored && files.length))) {
        if (integrity?.endsWith('mismatch')) throw new Error(`Stored integrity failure: ${video.sourceId}`);
        if (!stored) {
          const disk = await statfs(resolve('.local/minio/data'));
          if (disk.bavail * disk.bsize < 3 * 1024 ** 3) throw new Error('Storage has less than 3GiB free');
          bytes = await readFile(selectLocalVideo(files)!);
        } else bytes ??= await storage.readObject(row.bucket, row.objectKey, MAX_VIDEO_BYTES);
        const result = await importArchivedSourceVideo(workspace!, user!, video.sourceId, bytes);
        repairs.push({ sourceId: video.sourceId, videoId: video.videoId, ...result });
        console.log(JSON.stringify({ repaired: video.videoId, ...result }));
      }
      const periods = Object.fromEntries(Object.entries(row.metadata.csvPeriods ?? {}).map(([period, value]: [string, any]) => [period, { fields: Object.keys(value), collectedAt: value.collectedAt }]));
      videos.push({ sourceId: video.sourceId, videoId: video.videoId, sourceUrl: video.sourceUrl, assetId: video.assetId, stored, cover, byteSize: Number(row.byteSize) || 0, integrity, localFiles: files, periods });
    }
    products.push({ productId: product.productId, sourceProductId: product.sourceProductId, title: product.title, category: product.category,
      missingFields: fields.filter(field => !present(metadata[field])), periodFields: Object.fromEntries(Object.entries(metadata.csvPeriods ?? {}).map(([period, value]: [string, any]) => [period, Object.keys(value)])),
      counts: { videos: videos.length, stored: videos.filter(v => v.stored).length, covers: videos.filter(v => v.cover).length, missing: videos.filter(v => !v.stored).length }, videos });
    console.log(JSON.stringify({ product: product.sourceProductId, ...products.at(-1)!.counts }));
  }
  const videos = products.flatMap(p => p.videos);
  const report = { checkedAt: new Date().toISOString(), workspace, mode: repair ? 'pre-repair-with-actions' : 'read-only',
    summary: { products: products.length, videos: videos.length, stored: videos.filter(v => v.stored).length, covers: videos.filter(v => v.cover).length, missing: videos.filter(v => !v.stored).length,
      integrityFailures: videos.filter(v => v.integrity?.endsWith('mismatch')).length, missingWithLocalFiles: videos.filter(v => !v.stored && v.localFiles.length).length }, repairs, products };
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ summary: report.summary, repairs: repairs.length, output }, null, 2));
}
try { await audit(); } finally { await closeDatabase(); }
