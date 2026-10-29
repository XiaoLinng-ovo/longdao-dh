import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDysyncClient, dysyncBaseUrl, parseDysyncPage } from '../apps/server/src/infrastructure/dysync-client.ts';
import { MAX_VIDEO_BYTES } from '../apps/server/src/infrastructure/video-ingest.ts';

const row = { id: '1234567890123456789', awemeId: '7600000000000000001', videoSavePath: '/app/data/title/renamed.mp4' };
test('dysync bridge only connects to explicitly configured loopback services', () => {
  assert.equal(dysyncBaseUrl('http://127.0.0.1:10101'), 'http://127.0.0.1:10101');
  assert.equal(dysyncBaseUrl('http://[::1]:10101'), 'http://[::1]:10101');
  for (const url of ['https://example.com', 'http://127.0.0.1.evil.test', 'http://user:secret@localhost', 'file:///tmp/video', 'http://localhost/a', 'http://localhost/?token=secret']) {
    assert.throws(() => dysyncBaseUrl(url));
  }
});
test('dysync joins by string aweme_id, not title, local path, or rounded numbers', () => {
  assert.deepEqual(parseDysyncPage({ data: { data: [row], total: 1 } }).videos, [row]);
  assert.deepEqual(parseDysyncPage({ data: { data: [{ Id: row.id, AwemeId: row.awemeId, VideoSavePath: row.videoSavePath }], total: 1 } }).videos, [row]);
  assert.deepEqual(parseDysyncPage({ data: { data: [{ ...row, videoSavePath: '' }], total: 1 } }).videos, []);
  assert.deepEqual(parseDysyncPage({ data: { data: [{ ...row, onlyImgOrOnlyMp3: true }], total: 1 } }).videos, []);
  for (const invalid of [null, {}, { data: { data: [row], total: '1' } }, { data: { data: [{ ...row, awemeId: 7600000000000000001 }], total: 1 } }]) {
    assert.throws(() => parseDysyncPage(invalid));
  }
});
test('bridge reads all pages and downloads by dysync internal ID without exposing Douyin cookies', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const mock = (async (url, init) => {
    calls.push({ url: String(url), init: init! });
    if (String(url).includes('/play/')) return new Response('test-bytes', { headers: { 'content-type': 'video/mp4' } });
    const page = JSON.parse(String(init!.body)).pageIndex;
    return Response.json({ code: 0, data: { data: page === 1 ? [row] : [{ ...row, id: '1234567890123456790', awemeId: '7600000000000000002' }], total: 2 } });
  }) as typeof fetch;
  const client = createDysyncClient('http://localhost:10101', 'local-service-token', mock);
  const videos = await client.list();
  assert.equal(videos.length, 2);
  assert.equal((await client.download(videos[0])).toString(), 'test-bytes');
  assert.equal(calls[2].url, 'http://localhost:10101/api/Video/play/' + row.id);
  for (const call of calls) {
    assert.equal(call.init.redirect, 'error');
    assert.equal(new Headers(call.init.headers).get('authorization'), 'Bearer local-service-token');
    assert.equal(new Headers(call.init.headers).has('cookie'), false);
  }
});
test('bridge rejects failed/oversized downloads, error JSON, and stuck pagination', async () => {
  for (const response of [new Response('missing', { status: 404 }), Response.json({ error: 'not downloaded' }),
    new Response('x', { headers: { 'content-type': 'video/mp4', 'content-length': String(MAX_VIDEO_BYTES + 1) } })]) {
    const client = createDysyncClient('http://localhost', undefined, (async () => response) as typeof fetch);
    await assert.rejects(() => client.download(row));
  }
  const client = createDysyncClient('http://localhost', undefined, (async () => Response.json({ data: { data: [row], total: 3 } })) as typeof fetch);
  await assert.rejects(() => client.list(), /分页没有推进/);
});

test('bridge never reads returned filesystem paths or accepts invalid internal download IDs', async () => {
  let calls = 0;
  const client = createDysyncClient('http://127.0.0.1', undefined, (async (url) => {
    calls++;
    assert.equal(String(url), 'http://127.0.0.1/api/Video/play/' + row.id);
    return new Response('video fixture', { headers: { 'content-type': 'video/mp4' } });
  }) as typeof fetch);
  assert.equal((await client.download({ ...row, videoSavePath: 'http://external.invalid/private' })).toString(), 'video fixture');
  for (const id of ['../Config/paged', row.id + '?token=x', '1/../../secret', '']) {
    await assert.rejects(() => client.download({ ...row, id }), /内部视频 ID 无效/);
  }
  assert.equal(calls, 1);
});

test('bridge rejects unauthenticated lists, truncated files, and oversized list envelopes', async () => {
  const forbidden = createDysyncClient('http://localhost', undefined,
    (async () => Response.json({ message: 'denied' }, { status: 401 })) as typeof fetch);
  await assert.rejects(() => forbidden.list(), /HTTP 401/);
  const truncated = createDysyncClient('http://localhost', undefined,
    (async () => new Response('short', { headers: { 'content-type': 'video/mp4', 'content-length': '20' } })) as typeof fetch);
  await assert.rejects(() => truncated.download(row), /传输不完整/);
  const huge = createDysyncClient('http://localhost', undefined,
    (async () => new Response('{}', { headers: { 'content-length': String(17 * 1024 * 1024) } })) as typeof fetch);
  await assert.rejects(() => huge.list(), /超过大小限制/);
});
