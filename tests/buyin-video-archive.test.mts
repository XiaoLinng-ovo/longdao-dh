import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuyinBrowserLogins } from '../apps/server/src/modules/buyin-browser-login.js';
import { processNextBuyinArchive, startBuyinArchiveWorker } from '../apps/server/src/workers/buyin-video-archive.js';
import { VideoBrowserInteractionRequired, VideoSourceUnavailable } from '../apps/server/src/modules/buyin-video-downloader.js';
import type { DownloadJob } from '../apps/server/src/modules/video-download-service.js';
import { StorageOperationError } from '../apps/server/src/infrastructure/storage-errors.js';
import { BuyinMediaEnvironmentError } from '../apps/server/src/infrastructure/buyin-python-media.js';

const job = {id: 'job', workspaceId: 'workspace', sourceUrl: 'https://www.douyin.com/video/123456', leaseToken: 'token', attempts: 1} as DownloadJob;
async function fixture() {
  let emit!: (message: any) => void;
  const sent: unknown[] = [], released: unknown[] = [], ingested: unknown[] = [];
  const logins = new BuyinBrowserLogins(async message => {
    emit = message;
    return {send(command) {sent.push(command);}, async close() {}};
  }, Date.now, 'douyin');
  await logins.start('workspace', 'admin');
  emit({type: 'endpoint', endpoint: 'http://127.0.0.1:12345'});
  emit({type: 'state', status: 'ready'});
  return {logins, sent, released, ingested, emit, deps: {
    logins, async verify() {}, async claim() {return job;},
    async release(...args: unknown[]) {released.push(args);},
    async download() {return Buffer.from('fixture');},
    async ingest(...args: unknown[]) {ingested.push(args); return 'material';},
  }};
}

test('automatic archive uses the private browser and attaches to the original material', async () => {
  const f = await fixture();
  try {
    assert.equal(await processNextBuyinArchive(f.deps), true);
    assert.equal(f.ingested.length, 1);
    assert.equal((f.ingested[0] as unknown[])[2], true);
    assert.equal(f.released.length, 0);
    assert.equal(f.logins.available().length, 1);
  } finally {await f.logins.close();}
});

test('a confirmed deleted video is skipped without verification and the next job can run', async () => {
  const f = await fixture();
  const skipped: DownloadJob[]=[];
  try {
    f.deps.download=async()=>{throw new VideoSourceUnavailable('视频不存在');};
    const deps={...f.deps,async skipUnavailable(value:DownloadJob){skipped.push(value);return true;}};
    assert.equal(await processNextBuyinArchive(deps),true);
    assert.deepEqual(skipped,[job]);
    assert.equal(f.released.length,0);
    assert.equal(f.sent.length,0);
    assert.equal(f.logins.available().length,1);
    deps.download=async()=>Buffer.from('next video');
    assert.equal(await processNextBuyinArchive(deps),true);
    assert.equal(f.ingested.length,1);
  }finally{await f.logins.close();}
});

test('no login, busy browser and global environment failure do not consume attempts', async () => {
  const f = await fixture(); let claims = 0;
  f.deps.claim = async () => {claims++; return job;};
  try {
    const lease = f.logins.acquire('workspace', 'admin');
    assert.equal(await processNextBuyinArchive(f.deps), false);
    lease.release();
    f.deps.verify = async () => {throw new Error('storage unavailable');};
    assert.equal(await processNextBuyinArchive(f.deps), false);
    await f.logins.invalidate('workspace', 'admin');
    assert.equal(await processNextBuyinArchive(f.deps), false);
    assert.equal(claims, 0);
  } finally {await f.logins.close();}
});

test('login challenges return to web controls instead of requesting server desktop access', async () => {
  const f = await fixture();
  try {
    f.deps.download = async () => {throw new VideoBrowserInteractionRequired('login');};
    await processNextBuyinArchive(f.deps);
    assert.equal((f.released[0] as unknown[])[1], true);
    assert.deepEqual(f.sent, [{type: 'challenge', videoId: '123456'}]);
    assert.equal((await f.logins.get('workspace', 'admin')).status, 'waiting');
    assert.equal(f.ingested.length, 0);
  } finally {await f.logins.close();}
});

test('verification pauses claims and resumes the same video after the session is ready', async () => {
  const f = await fixture();
  let claims = 0;
  f.deps.claim = async () => {claims++; return job;};
  try {
    f.deps.download = async () => {throw new VideoBrowserInteractionRequired('late verification');};
    await processNextBuyinArchive(f.deps);
    assert.equal((f.released[0] as unknown[])[1], true);
    assert.equal(await processNextBuyinArchive(f.deps), false);
    assert.equal(claims, 1, 'waiting session must not consume further attempts');
    f.emit({type: 'state', status: 'ready'});
    f.deps.download = async () => Buffer.from('recovered video');
    assert.equal(await processNextBuyinArchive(f.deps), true);
    assert.equal(claims, 2);
    assert.equal(f.ingested.length, 1);
    assert.equal((f.ingested[0] as unknown[])[0], job);
    assert.equal(f.logins.available().length, 1);
  } finally {await f.logins.close();}
});

test('single video failure releases its attempt and leaves the session usable for subsequent jobs', async () => {
  const f = await fixture();
  try {
    f.deps.download = async () => {throw new Error('video unavailable');};
    await processNextBuyinArchive(f.deps);
    assert.equal((f.released[0] as unknown[])[1], false);
    assert.equal(f.logins.available().length, 1);
    f.deps.download = async () => Buffer.from('next video');
    await processNextBuyinArchive(f.deps);
    assert.equal(f.ingested.length, 1);
  } finally {await f.logins.close();}
});

test('archive worker shutdown drains in-flight upload', async () => {
  let finish!: (value: boolean) => void, closed = false;
  const stop = startBuyinArchiveWorker(() => {}, () => new Promise(resolve => {finish = resolve;}));
  const closing = stop().then(() => {closed = true;});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(closed, false); finish(true); await closing; assert.equal(closed, true);
});

test('a storage outage during ingestion preserves the video retry budget', async () => {
  const f = await fixture();
  try {
    f.deps.ingest = async () => {throw new StorageOperationError('STORAGE_UNAVAILABLE', 'storage unavailable', undefined);};
    await processNextBuyinArchive(f.deps);
    assert.equal((f.released[0] as unknown[])[3], true);
    assert.equal(f.logins.available().length, 1);
  } finally {await f.logins.close();}
});

test('missing Python download dependencies preserve the retry budget', async () => {
  const f = await fixture();
  try {
    f.deps.download = async () => {throw new BuyinMediaEnvironmentError('httpx missing');};
    await processNextBuyinArchive(f.deps);
    assert.equal((f.released[0] as unknown[])[3], true);
    assert.equal(f.ingested.length, 0);
    assert.equal(f.logins.available().length, 1);
  } finally {await f.logins.close();}
});
