/** Import an explicitly identified browser download into its original collected card. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, statfs, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { closeDatabase, query } from '../apps/server/src/infrastructure/postgres.js';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { MAX_VIDEO_BYTES } from '../apps/server/src/infrastructure/video-ingest.js';
import { loadArchiveCatalogue } from '../apps/server/src/modules/product-video-archive.js';
import { importArchivedSourceVideo } from '../apps/server/src/modules/video-download-service.js';

const option = (name: string) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const workspace = option('--workspace');
const user = option('--user');
if (!workspace || !user) throw new Error('--workspace and --user required');
const files: Array<{ videoId: string; path: string }> = JSON.parse(option('--files') ?? '[]');
if (!files.length || files.length > 50 || new Set(files.map(f => f.videoId)).size !== files.length) throw new Error('Provide 1-50 unique verified video downloads');
const output = resolve(option('--output') ?? '.local/verified-media-import.json');
const completed: unknown[] = [];
try {
  const catalogue = await loadArchiveCatalogue(workspace);
  if (catalogue.length !== Number(option('--expected-products'))) throw new Error('Product scope changed');
  for (const file of files) {
    const matches = catalogue.flatMap(p => p.videos).filter(v => v.videoId === file.videoId);
    if (matches.length !== 1) throw new Error(`Ambiguous or unknown target video: ${file.videoId}`);
    const disk = await statfs(resolve('.local/minio/data'));
    if (disk.bavail * disk.bsize < 3 * 1024 ** 3) throw new Error('Storage has less than 3GiB free; stopped without deleting any files');
    const bytes = await readFile(resolve(file.path));
    if (!bytes.length || bytes.length > MAX_VIDEO_BYTES) throw new Error('Invalid file size');
    const result = await importArchivedSourceVideo(workspace, user, matches[0].sourceId, bytes);
    const asset = (await query<{ bucket: string; objectKey: string; checksum: string }>(
      'SELECT bucket,object_key AS "objectKey",checksum FROM assets WHERE workspace_id=$1 AND id=$2', [workspace, result.assetId]))!.rows[0];
    const stored = await getObjectStorage().readObject(asset.bucket, asset.objectKey, MAX_VIDEO_BYTES);
    if (!asset.checksum || createHash('sha256').update(stored).digest('hex') !== asset.checksum) throw new Error('Stored checksum verification failed');
    completed.push({ videoId: file.videoId, sourceId: matches[0].sourceId, ...result, byteSize: stored.length, checksumVerified: true });
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify({ workspace, updatedAt: new Date().toISOString(), completed }, null, 2));
    console.log(JSON.stringify(completed.at(-1)));
  }
} finally { await closeDatabase(); }
