import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { test } from 'node:test';
import { generateOriginalClip, VideoProviderError } from '../apps/server/src/infrastructure/ai-providers/video.ts';

const mp4 = Buffer.alloc(128);
mp4.write('ftyp', 4);

async function fixture(handler: RequestListener, run: (input: Parameters<typeof generateOriginalClip>[0]) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await run({
      config: { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + port + '/v1', apiKey: 'private-fixture-key',
        model: 'fixture-video', size: '720x1280', durationSeconds: 5 },
      prompt: 'New product scene', reference: Buffer.from('fixture-image'), seconds: 4,
      pollIntervalMs: 1, retryDelayMs: 1, onSubmitted: async () => undefined,
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test('status network errors and HTTP 503 recover without resubmitting a paid shot', async () => {
  let creates = 0, polls = 0, downloads = 0, submitted = 0;
  await fixture((req, res) => {
    req.resume();
    if (req.method === 'POST') { creates++; res.end(JSON.stringify({ id: 'saved-job', status: 'queued' })); }
    else if (req.url?.endsWith('/content')) { downloads++; res.end(mp4); }
    else {
      polls++;
      if (polls === 1) req.socket.destroy();
      else if (polls === 2) { res.statusCode = 503; res.end('unavailable'); }
      else res.end(JSON.stringify({ id: 'saved-job', status: 'completed' }));
    }
  }, async input => {
    const result = await generateOriginalClip({ ...input, onSubmitted: async id => { submitted++; assert.equal(id, 'saved-job'); } });
    assert.deepEqual(result.bytes, mp4);
  });
  assert.deepEqual({ creates, polls, downloads, submitted }, { creates: 1, polls: 3, downloads: 1, submitted: 1 });
});

test('saved job resumes through HTTP 429 and interrupted content reads, never another POST', async () => {
  let creates = 0, polls = 0, downloads = 0;
  await fixture((req, res) => {
    req.resume();
    if (req.method === 'POST') { creates++; res.end('{}'); }
    else if (req.url?.endsWith('/content')) {
      downloads++;
      if (downloads === 1) {
        res.writeHead(200, { 'content-length': mp4.length }); res.write(mp4.subarray(0, 12));
        setTimeout(() => res.destroy(), 10);
      } else res.end(mp4);
    } else {
      polls++;
      if (polls === 1) { res.statusCode = 429; res.end('rate limited'); }
      else res.end(JSON.stringify({ id: 'saved-job', status: 'completed' }));
    }
  }, async input => {
    const result = await generateOriginalClip({ ...input, existingJobId: 'saved-job', onSubmitted: async () => assert.fail('must resume') });
    assert.equal(result.providerJobId, 'saved-job'); assert.deepEqual(result.bytes, mp4);
  });
  assert.deepEqual({ creates, polls, downloads }, { creates: 0, polls: 2, downloads: 2 });
});

test('read retries are bounded and retain an actionable phase-specific error', async () => {
  let reads = 0;
  await fixture((req, res) => { req.resume(); reads++; res.statusCode = 502; res.end('private-upstream-response'); }, async input => {
    await assert.rejects(() => generateOriginalClip({ ...input, existingJobId: 'saved-job' }), error => {
      assert.ok(error instanceof VideoProviderError);
      assert.equal(error.code, 'VIDEO_PROVIDER_HTTP_ERROR'); assert.equal(error.stage, 'poll');
      assert.equal(error.httpStatus, 502); assert.match(error.message, /查询视频生成进度.*HTTP 502/);
      assert.ok(!error.message.includes('private-fixture-key')); assert.ok(!error.message.includes('private-upstream-response'));
      return true;
    });
  });
  assert.equal(reads, 4);
});

for (const status of [400, 401, 403, 404]) {
  test('permanent HTTP ' + status + ' fails immediately without repeating a read', async () => {
    let requests = 0;
    await fixture((req, res) => { req.resume(); requests++; res.statusCode = status; res.end('invalid'); }, async input => {
      await assert.rejects(() => generateOriginalClip({ ...input, existingJobId: 'saved-job' }), error =>
        error instanceof VideoProviderError && error.httpStatus === status);
    });
    assert.equal(requests, 1);
  });
}

for (const mode of ['disconnect', 'http503']) {
  test('ambiguous POST ' + mode + ' is never automatically submitted twice', async () => {
    let creates = 0, callbacks = 0;
    await fixture((req, res) => {
      creates++; req.resume();
      if (mode === 'disconnect') req.socket.destroy();
      else { res.statusCode = 503; res.end('unavailable'); }
    }, async input => {
      await assert.rejects(() => generateOriginalClip({ ...input, onSubmitted: async () => { callbacks++; } }), error =>
        error instanceof VideoProviderError && error.stage === 'submit' &&
        error.code === (mode === 'disconnect' ? 'VIDEO_SUBMISSION_UNCERTAIN' : 'VIDEO_PROVIDER_HTTP_ERROR'));
    });
    assert.equal(creates, 1); assert.equal(callbacks, 0);
  });
}

test('the shared deadline aborts a hung status request instead of waiting for each full request timeout', async () => {
  await fixture(req => { req.resume(); }, async input => {
    const start = Date.now();
    await assert.rejects(() => generateOriginalClip({ ...input, existingJobId: 'saved-job', timeoutMs: 40 }), error =>
      error instanceof VideoProviderError && error.code === 'VIDEO_GENERATION_TIMEOUT');
    assert.ok(Date.now() - start < 1000);
  });
});

test('cancel checks during recovery stop further reads and are not retried as network failures', async () => {
  let requests = 0, checks = 0;
  await fixture((req, res) => { req.resume(); requests++; res.statusCode = 503; res.end('unavailable'); }, async input => {
    await assert.rejects(() => generateOriginalClip({ ...input, existingJobId: 'saved-job', onProgress: async () => {
      if (++checks > 1) throw new Error('TASK_STOPPED');
    } }), /TASK_STOPPED/);
  });
  assert.equal(requests, 1);
});
