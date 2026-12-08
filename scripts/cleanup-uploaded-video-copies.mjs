import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import { Pool } from 'pg';
import { S3Client, HeadObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const workspace = '20000000-0000-0000-0000-000000000001';
const project = process.cwd();
const roots = [
  path.join(process.env.USERPROFILE, 'Videos', '\u667a\u80fd\u5e26\u8d27\u5e73\u53f0', 'product-videos', workspace),
  path.join(project, 'incoming', 'product-videos', workspace),
];
const reportDir = path.join(project, 'artifacts', 'video-copy-cleanup');
const bucket = process.env.STORAGE_BUCKET;
const endpoint = process.env.STORAGE_ENDPOINT;
if (process.env.STORAGE_PROVIDER !== 'minio' || !bucket || !endpoint) throw new Error('Unexpected storage configuration');
const db = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c search_path=commerce,public' });
const s3 = new S3Client({ region: process.env.STORAGE_REGION || 'us-east-1', endpoint, forcePathStyle: true,
  credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY, secretAccessKey: process.env.STORAGE_SECRET_KEY } });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const fail = (message) => { throw new Error(message); };

async function rows() {
  return (await db.query(`SELECT v.id, v.asset_id,
    v.metadata->>'sourceProductId' AS product, v.metadata->>'sourceVideoId' AS video,
    a.bucket, a.object_key, a.byte_size, a.checksum, a.status, a.deleted_at,
    a.metadata->>'mediaValidated' AS validated,
    c.id AS cover_id, c.bucket AS cover_bucket, c.object_key AS cover_key,
    c.byte_size AS cover_bytes, c.status AS cover_status, c.deleted_at AS cover_deleted
    FROM video_materials v
    LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
    LEFT JOIN assets c ON c.id::text=v.metadata->>'coverAssetId' AND c.workspace_id=v.workspace_id
    WHERE v.workspace_id=$1 AND v.metadata->>'collectionFormat'='buyin-csv-v1'`, [workspace])).rows;
}
function indexRows(records) {
  const result = new Map();
  for (const row of records) {
    const key = `${row.product}/${row.video}`;
    result.set(key, [...(result.get(key) || []), row]);
  }
  return result;
}
function validRow(row) {
  if (!row || row.status !== 'ready' || row.deleted_at || row.validated !== 'true'
    || row.cover_status !== 'ready' || row.cover_deleted || !row.cover_id
    || row.bucket !== bucket || row.cover_bucket !== bucket
    || !row.object_key?.startsWith(`${workspace}/products/`)
    || !row.cover_key?.startsWith(`${workspace}/`)
    || !/^[a-f0-9]{64}$/i.test(row.checksum || '')
    || !(Number(row.byte_size) > 0) || !(Number(row.cover_bytes) > 0)) fail('Not a fully uploaded and validated video with cover');
}
async function safeFile(file) {
  const absolute = path.resolve(file);
  const root = roots.find((r) => {
    const parts = path.relative(r, absolute).split(path.sep);
    return parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+\.mp4$/.test(parts[1]);
  });
  if (!root) fail('Outside approved archive layout');
  let current = path.parse(absolute).root;
  for (const segment of absolute.slice(current.length).split(path.sep)) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink()) fail('Linked path excluded');
  }
  if ((await fs.realpath(absolute)).toLowerCase() !== absolute.toLowerCase()) fail('Resolved path changed');
  const stat = await fs.lstat(absolute);
  if (!stat.isFile() || stat.nlink !== 1) fail('Not a standalone regular file');
  return { root, size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino, dev: stat.dev };
}
async function hashBody(body) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const part of body) { hash.update(part); bytes += part.length; }
  return { checksum: hash.digest('hex'), bytes };
}
async function heads(row) {
  validRow(row);
  const video = await s3.send(new HeadObjectCommand({ Bucket: row.bucket, Key: row.object_key }));
  const cover = await s3.send(new HeadObjectCommand({ Bucket: row.cover_bucket, Key: row.cover_key }));
  if (video.ContentLength !== Number(row.byte_size) || cover.ContentLength !== Number(row.cover_bytes)
    || !video.ContentType?.startsWith('video/') || !cover.ContentType?.startsWith('image/')
    || !video.ETag || !cover.ETag) fail('Remote media length or type mismatch');
  return { videoEtag: video.ETag, coverEtag: cover.ETag };
}
async function parallel(items, worker, concurrency = 3) {
  let cursor = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < items.length) { const i = cursor++; await worker(items[i], i); }
  }));
}
async function writeJson(file, data, exclusive = false) {
  await fs.writeFile(file, JSON.stringify(data, null, 2), { flag: exclusive ? 'wx' : 'w' });
}
async function inventory() {
  const candidates = [];
  const preserved = [];
  for (const root of roots) {
    for (const folder of await fs.readdir(root, { withFileTypes: true })) {
      if (!folder.isDirectory() || !/^\d+$/.test(folder.name)) { preserved.push(path.join(root, folder.name)); continue; }
      for (const entry of await fs.readdir(path.join(root, folder.name), { withFileTypes: true })) {
        const file = path.join(root, folder.name, entry.name);
        if (entry.isFile() && /^\d+\.mp4$/.test(entry.name)) candidates.push({ file, product: folder.name, video: entry.name.slice(0, -4) });
        else preserved.push(file);
      }
    }
  }
  return { candidates, preserved };
}
async function plan() {
  const records = await rows();
  const bySource = indexRows(records);
  const { candidates, preserved } = await inventory();
  const report = { version: 1, workspace, endpoint, bucket, createdAt: new Date().toISOString(), roots,
    candidates: candidates.length, preserved, verified: [], skipped: [] };
  const remote = new Map();
  let done = 0;
  console.log(JSON.stringify({ phase: 'verify-start', candidates: candidates.length, materialRows: records.length, roots }));
  await parallel(candidates, async (item) => {
    try {
      const matches = bySource.get(`${item.product}/${item.video}`);
      if (matches?.length !== 1) fail('Missing or ambiguous platform association');
      const row = matches[0];
      validRow(row);
      const before = await safeFile(item.file);
      if (before.size !== Number(row.byte_size)) fail('Local file size differs from uploaded video');
      const local = await hashBody(createReadStream(item.file));
      if (local.checksum !== row.checksum.toLowerCase() || local.bytes !== before.size) fail('Local SHA256 differs from uploaded checksum');
      const cacheKey = `${row.asset_id}/${row.cover_id}`;
      if (!remote.has(cacheKey)) remote.set(cacheKey, (async () => {
        const metadata = await heads(row);
        const object = await s3.send(new GetObjectCommand({ Bucket: row.bucket, Key: row.object_key }));
        if (!object.Body) fail('Missing remote video body');
        const actual = await hashBody(object.Body);
        if (actual.bytes !== Number(row.byte_size) || actual.checksum !== row.checksum.toLowerCase()) fail('Remote video SHA256 mismatch');
        const after = await heads(row);
        if (metadata.videoEtag !== after.videoEtag || metadata.coverEtag !== after.coverEtag) fail('Remote object changed during verification');
        return metadata;
      })());
      const metadata = await remote.get(cacheKey);
      const after = await safeFile(item.file);
      if (JSON.stringify(before) !== JSON.stringify(after)) fail('Local file changed during verification');
      report.verified.push({ ...item, ...before, ...metadata, checksum: local.checksum,
        materialId: row.id, assetId: row.asset_id, coverId: row.cover_id,
        objectKey: row.object_key, coverKey: row.cover_key });
    } catch (error) { report.skipped.push({ ...item, reason: error.message }); }
    if (++done % 100 === 0) console.log(JSON.stringify({ phase: 'verify', done, total: candidates.length, verified: report.verified.length, skipped: report.skipped.length }));
  });
  report.completedAt = new Date().toISOString();
  report.totalBytes = report.verified.reduce((sum, item) => sum + item.size, 0);
  const file = path.join(reportDir, `verified-plan-${stamp}.json`);
  await writeJson(file, report, true);
  console.log(JSON.stringify({ phase: 'plan-complete', file, verified: report.verified.length, skipped: report.skipped.length, bytes: report.totalBytes }));
}
async function apply(file) {
  const source = path.resolve(file);
  if (path.dirname(source).toLowerCase() !== reportDir.toLowerCase()) fail('Plan outside report directory');
  const report = JSON.parse(await fs.readFile(source, 'utf8'));
  if (report.version !== 1 || report.workspace !== workspace || report.endpoint !== endpoint || report.bucket !== bucket
    || JSON.stringify(report.roots) !== JSON.stringify(roots)
    || !report.completedAt || Date.now() - Date.parse(report.completedAt) > 3600000) fail('Stale or incompatible plan');
  const bySource = indexRows(await rows());
  const result = { workspace, sourcePlan: source, startedAt: new Date().toISOString(), deleted: [], retained: [] };
  const resultFile = path.join(reportDir, `deletion-result-${stamp}.json`);
  const journal = path.join(reportDir, `deletion-journal-${stamp}.jsonl`);
  await writeJson(resultFile, result, true);
  for (const item of report.verified) {
    try {
      const matches = bySource.get(`${item.product}/${item.video}`);
      if (matches?.length !== 1) fail('Association no longer unique');
      const row = matches[0];
      validRow(row);
      if (row.id !== item.materialId || row.asset_id !== item.assetId || row.cover_id !== item.coverId
        || row.object_key !== item.objectKey || row.cover_key !== item.coverKey || row.checksum.toLowerCase() !== item.checksum) fail('Platform association changed');
      const before = await safeFile(item.file);
      for (const key of ['size', 'mtimeMs', 'ino', 'dev', 'root']) if (before[key] !== item[key]) fail('Local file identity changed');
      const metadata = await heads(row);
      if (metadata.videoEtag !== item.videoEtag || metadata.coverEtag !== item.coverEtag) fail('Remote object changed');
      const local = await hashBody(createReadStream(item.file));
      if (local.bytes !== item.size || local.checksum !== item.checksum) fail('Local file content changed');
      const after = await safeFile(item.file);
      if (JSON.stringify(before) !== JSON.stringify(after)) fail('Local file changed before deletion');
      await fs.appendFile(journal, JSON.stringify({ event: 'delete-intent', file: item.file, bytes: item.size, checksum: item.checksum }) + '\n');
      await fs.unlink(item.file);
      result.deleted.push({ file: item.file, bytes: item.size, checksum: item.checksum, materialId: item.materialId });
      await fs.appendFile(journal, JSON.stringify({ event: 'deleted', file: item.file }) + '\n');
    } catch (error) { result.retained.push({ file: item.file, reason: error.message }); }
    const done = result.deleted.length + result.retained.length;
    if (done % 100 === 0) {
      await writeJson(resultFile, result);
      console.log(JSON.stringify({ phase: 'delete', done, total: report.verified.length, deleted: result.deleted.length, retained: result.retained.length }));
    }
  }
  result.completedAt = new Date().toISOString();
  result.totalBytes = result.deleted.reduce((sum, item) => sum + item.bytes, 0);
  result.perRoot = roots.map((root) => ({ root, count: result.deleted.filter((item) => item.file.startsWith(root + path.sep)).length,
    bytes: result.deleted.filter((item) => item.file.startsWith(root + path.sep)).reduce((sum, item) => sum + item.bytes, 0) }));
  result.preservedPathMissing = [];
  for (const file of report.preserved) { try { await fs.lstat(file); } catch { result.preservedPathMissing.push(file); } }
  await writeJson(resultFile, result);
  console.log(JSON.stringify({ phase: 'delete-complete', file: resultFile, deleted: result.deleted.length, retained: result.retained.length,
    bytes: result.totalBytes, perRoot: result.perRoot, preservedPathMissing: result.preservedPathMissing.length }));
}
async function postverify() {
  const records = await rows();
  const uploaded = records.filter((row) => row.asset_id && row.cover_id);
  const result = { workspace, checkedAt: new Date().toISOString(), materialRows: records.length, uploaded: uploaded.length,
    linkOnly: records.filter((row) => !row.asset_id).length, errors: [], playbackSamples: [] };
  await parallel(uploaded, async (row) => {
    try { await heads(row); } catch (error) { result.errors.push({ materialId: row.id, reason: error.message }); }
  }, 6);
  for (const row of [uploaded[0], uploaded[Math.floor(uploaded.length / 2)], uploaded.at(-1)].filter(Boolean)) {
    try {
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: row.bucket, Key: row.object_key }), { expiresIn: 60 });
      const response = await fetch(url, { headers: { Range: 'bytes=0-1023' }, signal: AbortSignal.timeout(30000) });
      const body = Buffer.from(await response.arrayBuffer());
      const valid = response.status === 206 && body.length === 1024 && body.subarray(4, 8).toString() === 'ftyp';
      result.playbackSamples.push({ materialId: row.id, status: response.status, bytes: body.length, valid });
    } catch (error) { result.playbackSamples.push({ materialId: row.id, valid: false, reason: error.message }); }
  }
  const file = path.join(reportDir, `post-verification-${stamp}.json`);
  await writeJson(file, result, true);
  console.log(JSON.stringify({ phase: 'postverify-complete', file, ...result }));
  if (result.errors.length || result.playbackSamples.some((item) => !item.valid)) process.exitCode = 1;
}
try {
  await fs.mkdir(reportDir, { recursive: true });
  if (process.argv[2] === '--apply' && process.argv[3]) await apply(process.argv[3]);
  else if (process.argv[2] === '--postverify') await postverify();
  else if (process.argv.length === 2) await plan();
  else fail('Usage: node --import ./scripts/register-runtime-config.mjs scripts/cleanup-uploaded-video-copies.mjs [--apply PLAN | --postverify]');
} finally { await db.end(); s3.destroy(); }
