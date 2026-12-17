import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { S3Client, GetObjectCommand, PutObjectCommand, paginateListObjectsV2 } from '@aws-sdk/client-s3';

const [mode, directory] = process.argv.slice(2);
if (!['export', 'restore'].includes(mode) || !directory) throw new Error('Usage: objects.mjs export|restore DIRECTORY');
const { STORAGE_BUCKET: bucket, STORAGE_ENDPOINT: endpoint, STORAGE_ACCESS_KEY: accessKeyId,
  STORAGE_SECRET_KEY: secretAccessKey } = process.env;
if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) throw new Error('Object store configuration is incomplete');
const s3 = new S3Client({ endpoint, region: process.env.STORAGE_REGION || 'us-east-1', forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey }, requestChecksumCalculation: 'WHEN_REQUIRED' });
const fileFor = key => createHash('sha256').update(key).digest('hex');
const digestFile = async path => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};

async function inventory() {
  const rows = [];
  for await (const page of paginateListObjectsV2({ client: s3 }, { Bucket: bucket })) {
    for (const object of page.Contents ?? []) rows.push({ key: object.Key, size: object.Size, etag: object.ETag });
  }
  return rows.sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)));
}

if (mode === 'export') {
  await mkdir(join(directory, 'files'));
  const before = await inventory();
  const objects = [];
  for (const object of before) {
    const data = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: object.key, IfMatch: object.etag }));
    if (data.ContentLength !== object.size || data.ETag !== object.etag) throw new Error('Object changed during backup');
    const hash = createHash('sha256');
    await pipeline(data.Body, new Transform({ transform(chunk, _, done) { hash.update(chunk); done(null, chunk); } }),
      createWriteStream(join(directory, 'files', fileFor(object.key)), { flags: 'wx', mode: 0o600 }));
    objects.push({ ...object, sha256: hash.digest('hex'), contentType: data.ContentType,
      cacheControl: data.CacheControl, contentDisposition: data.ContentDisposition, metadata: data.Metadata });
  }
  if (JSON.stringify(before) !== JSON.stringify(await inventory())) throw new Error('Object inventory changed during backup');
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({ bucket, objects }) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`Exported ${objects.length} objects`);
} else {
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  if (manifest.bucket !== bucket || (await inventory()).length) throw new Error('Restore requires the expected empty bucket');
  for (const object of manifest.objects) {
    const path = join(directory, 'files', fileFor(object.key));
    if (await digestFile(path) !== object.sha256) throw new Error('Backed up object checksum failed');
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: object.key, Body: createReadStream(path),
      ContentLength: object.size, ContentType: object.contentType, CacheControl: object.cacheControl,
      ContentDisposition: object.contentDisposition, Metadata: object.metadata }));
    const restored = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: object.key }));
    const hash = createHash('sha256');
    for await (const chunk of restored.Body) hash.update(chunk);
    if (hash.digest('hex') !== object.sha256) throw new Error('Restored object checksum failed');
  }
  console.log(`Restored and verified ${manifest.objects.length} objects`);
}
