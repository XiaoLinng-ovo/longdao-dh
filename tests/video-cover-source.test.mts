import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvedCoverUrl, CoverSourceError, fetchCoverSource } from '../apps/server/src/modules/video-cover-source.js';
import { getVideoDownloadWorkerState, setVideoDownloadWorkerState } from '../apps/server/src/workers/video-download-state.js';

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01]);
const url = 'https://p3-sign.douyinpic.com/fixture.jpg';

test('expired signed covers fail explicitly without making a doomed network request', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return new Response(jpeg); };
  await assert.rejects(fetchCoverSource(url + '?x-expires=1', fetcher as typeof fetch), (e: unknown) => e instanceof CoverSourceError && e.code === 'COVER_SOURCE_EXPIRED' && e.statusCode === 409);
  assert.equal(calls, 0);
});

test('valid signed covers remain readable and are identified from actual bytes', async () => {
  const result = await fetchCoverSource(url + '?x-expires=' + (Math.floor(Date.now() / 1000) + 3600), (async () => new Response(jpeg, { headers: { 'content-type': 'text/plain' } })) as typeof fetch);
  assert.equal(result.mimeType, 'image/jpeg');
  assert.deepEqual(result.bytes, jpeg);
});

test('permanent upstream failures are distinguished from transient server outages', async () => {
  for (const status of [401, 403, 404, 410]) {
    await assert.rejects(fetchCoverSource(url, (async () => new Response('denied', { status })) as typeof fetch), (e: unknown) => e instanceof CoverSourceError && e.code === 'COVER_SOURCE_REJECTED');
  }
  await assert.rejects(fetchCoverSource(url, (async () => new Response('busy', { status: 503 })) as typeof fetch), /COVER_SOURCE_HTTP_503/);
});

test('cover safety checks still reject unsafe hosts, non-images and oversized bodies', async () => {
  for (const raw of ['http://p3-sign.douyinpic.com/a', 'https://douyinpic.com.attacker.invalid/a', 'https://user:secret@douyinpic.com/a', 'https://127.0.0.1/a']) assert.equal(approvedCoverUrl(raw), undefined);
  await assert.rejects(fetchCoverSource(url, (async () => new Response('<html>error</html>')) as typeof fetch), /COVER_SOURCE_NOT_IMAGE/);
  await assert.rejects(fetchCoverSource(url, (async () => new Response(jpeg, { headers: { 'content-length': '8388609' } })) as typeof fetch), /COVER_SOURCE_TOO_LARGE/);
});

test('API-only mode reports an unstarted worker as stopped and returns an isolated snapshot', () => {
  const initial = getVideoDownloadWorkerState();
  assert.equal(initial.state, 'stopped');
  assert.equal(initial.online, false);
  initial.state = 'ready';
  assert.equal(getVideoDownloadWorkerState().state, 'stopped');
  setVideoDownloadWorkerState({ state: 'ready', detail: 'Fixture worker started', online: true });
  assert.equal(getVideoDownloadWorkerState().online, true);
  setVideoDownloadWorkerState({ ...initial, state: 'stopped' });
});

test('product CDN images use the trusted channel without admitting lookalike hosts', async () => {
  assert.ok(approvedCoverUrl('https://p26-item.ecombdimg.com/product.jpg'));
  assert.equal(approvedCoverUrl('https://ecombdimg.com.attacker.invalid/product.jpg'), undefined);
  const result = await fetchCoverSource('https://p26-item.ecombdimg.com/product.jpg', (async (_url, options) => {
    assert.equal(options?.redirect, 'manual');
    return new Response(jpeg);
  }) as typeof fetch);
  assert.deepEqual(result.bytes, jpeg);
});

test('each redirect is validated before requesting and shares the original timeout', async () => {
  const calls: string[] = [], signals: unknown[] = [];
  const fetcher = (async (input, options) => {
    calls.push(String(input)); signals.push(options?.signal);
    return calls.length === 1 ? new Response(null, { status: 302, headers: { location: 'https://p3-item.ecombdimg.com/final.jpg' } }) : new Response(jpeg);
  }) as typeof fetch;
  assert.deepEqual((await fetchCoverSource(url, fetcher)).bytes, jpeg);
  assert.equal(calls.length, 2);
  assert.equal(signals[0], signals[1]);
  for (const target of ['https://127.0.0.1/private', 'https://untrusted.invalid/a', 'http://p3-item.ecombdimg.com/a']) {
    let count = 0;
    await assert.rejects(fetchCoverSource(url, (async () => {
      count++; return new Response(null, { status: 302, headers: { location: target } });
    }) as typeof fetch), /COVER_REDIRECT_NOT_ALLOWED/);
    assert.equal(count, 1);
  }
  let count = 0;
  await assert.rejects(fetchCoverSource(url, (async () => {
    count++; return new Response(null, { status: 302, headers: { location: url } });
  }) as typeof fetch), /COVER_REDIRECT_LIMIT/);
  assert.equal(count, 6);
});
