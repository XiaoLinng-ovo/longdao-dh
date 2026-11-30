import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { test, type TestContext } from 'node:test';
import { generateOriginalClip, VideoProviderError } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { validVideoQuoteEvidence, videoQuoteEvidence } from '../apps/server/src/infrastructure/ai-providers/video-quote-evidence.ts';

const mp4 = Buffer.alloc(128);
mp4.write('ftyp', 4);
const reference = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=', 'base64');

test('quote currency and explicit zero are observed without estimating or normalizing',()=>{
  const request={model:'seedance-2.0-mini',operation:'image-to-video',resolution:'720p',duration_seconds:5};
  for(const currency of [undefined,'usd',' USD','US','USD\n',123]) {
    const value=videoQuoteEvidence({pricing_version:'fixture',amount:'0',currency},request);
    assert.equal(value.monetaryStatus,'unavailable');assert.equal(value.amount,null);assert.equal(value.currency,null);
  }
  const zero=videoQuoteEvidence({pricing_version:'fixture',amount:'0.000',currency:'USD'},request);
  assert.equal(zero.amount,'0.000');assert.equal(zero.monetaryStatus,'observed');assert.equal(validVideoQuoteEvidence(zero),true);
  assert.equal(validVideoQuoteEvidence({...zero,expiresAt:'invalid'}),false);
  assert.equal(validVideoQuoteEvidence({...zero,monetaryStatus:'settled'}),false);
});

test('quote evidence persists exact decimal strings before submission without opaque secrets', async t => {
  const order: string[] = [];
  await fixture(t, (req,res) => {
    req.resume(); order.push(req.method === 'POST' ? 'submit' : 'download');
    if (req.method === 'POST') res.end(JSON.stringify({id:'quoted-job',status:'completed',seconds:5})); else res.end(mp4);
  }, async input => {
    await generateOriginalClip({...input,onQuoteEvidence:async evidence => {
      order.push('persist'); assert.equal(validVideoQuoteEvidence(evidence),true);
      assert.equal(evidence.amount,'0.050000000001'); assert.equal(evidence.currency,'USD');
      assert.equal(evidence.kind,'observed-quote-only'); assert.equal(evidence.monetaryStatus,'observed');
      assert.deepEqual(evidence.request,{model:'seedance-2.0-mini',operation:'image-to-video',resolution:'720p',duration_seconds:5});
      const serialized=JSON.stringify(evidence);
      for(const secret of ['private-fixture-key','sensitive-quote-token','sensitive-pricing-version','Product advertising scene','unit_price']) assert.ok(!serialized.includes(secret));
      assert.equal(validVideoQuoteEvidence({...evidence,quote_token:'secret'}),false);
    },onSubmitting:async()=>{order.push('submitting');}});
  }, (req,res)=>{req.resume();res.end(JSON.stringify({pricing_version:'sensitive-pricing-version',quote_token:'sensitive-quote-token',
    amount:'0.050000000001',currency:'USD',unit_price:'999',billing_mode:'per_second'}));});
  assert.deepEqual(order,['persist','submitting','submit','download']);
});

for(const amount of [undefined,0.05,'1e-2','-1','01.00','NaN','0.05\n','9'.repeat(16),'0.'+'1'.repeat(13)]) {
  test('ambiguous quote amount is unavailable, never synthesized: '+String(amount),async t=>{
    await fixture(t,(req,res)=>{req.resume();if(req.method==='POST')res.end(JSON.stringify({id:'unknown-price',status:'completed'}));else res.end(mp4);},
      async input=>{await generateOriginalClip({...input,onQuoteEvidence:async evidence=>{
        assert.equal(validVideoQuoteEvidence(evidence),true);assert.equal(evidence.monetaryStatus,'unavailable');
        assert.equal(evidence.amount,null);assert.equal(evidence.currency,null);
      }});},(req,res)=>{req.resume();res.end(JSON.stringify({pricing_version:'fixture',amount,currency:'USD'}));});
  });
}

test('quote journal failure prevents submission and does not retry pricing',async t=>{
  let quotes=0,creates=0;
  await fixture(t,(req,res)=>{creates++;req.resume();res.end('{}');},async input=>{
    await assert.rejects(generateOriginalClip({...input,onQuoteEvidence:async()=>{throw new Error('JOURNAL_UNAVAILABLE');}}),/JOURNAL_UNAVAILABLE/);
  },(req,res)=>{quotes++;req.resume();res.end(JSON.stringify({pricing_version:'fixture',amount:'0',currency:'USD'}));});
  assert.equal(quotes,1);assert.equal(creates,0);
});

test('unrepresentable expiry fails before journal persistence or paid submission',async t=>{
  let creates=0;
  await fixture(t,(req,res)=>{creates++;req.resume();res.end('{}');},async input=>{
    await assert.rejects(generateOriginalClip({...input,onQuoteEvidence:async()=>assert.fail('invalid quote must not be persisted')}),
      error=>error instanceof VideoProviderError&&error.code==='VIDEO_PRICING_INVALID');
  },(req,res)=>{req.resume();res.end(JSON.stringify({pricing_version:'fixture',expires_at:Number.MAX_VALUE}));});
  assert.equal(creates,0);
});

test('paid recovery never calls the quote journal',async t=>{
  await fixture(t,(req,res)=>{req.resume();assert.equal(req.method,'GET');if(req.url?.endsWith('/content'))res.end(mp4);else res.end(JSON.stringify({id:'paid-job',status:'completed'}));},
    async input=>{await generateOriginalClip({...input,existingJobId:'paid-job',onQuoteEvidence:async()=>assert.fail('recovery must not quote')});},()=>assert.fail('no new quote'));
});

async function fixture(t: TestContext, handler: RequestListener, run: (input: Parameters<typeof generateOriginalClip>[0]) => Promise<void>, quoteHandler?: RequestListener) {
  const server = createServer((req, res) => {
    if (req.url === '/v1/sub2api/videos/pricing') {
      if (quoteHandler) quoteHandler(req, res);
      else { req.resume(); res.end(JSON.stringify({ pricing_version: 'fixture-pricing-version' })); }
    } else handler(req, res);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const realFetch = globalThis.fetch;
  const mocked = t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(new URL(url).origin, 'https://ai.longdaoec.com');
    return realFetch('http://127.0.0.1:' + port + new URL(url).pathname, options);
  });
  try {
    await run({
      config: { configId: 'fixture', baseUrl: 'https://ai.longdaoec.com/v1', apiKey: 'private-fixture-key',
        model: 'seedance-2.0-mini', size: '720x1280', durationSeconds: 5 },
      prompt: 'Product advertising scene', reference, seconds: 5,
      pollIntervalMs: 1, retryDelayMs: 1, onSubmitted: async () => undefined,
    });
  } finally {
    mocked.mock.restore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

for (const size of ['720x1280', '1280x720'] as const) {
  test('Seedance submits exact duration, reference image and compatible fields for ' + size, async t => {
    let creates = 0, reads = 0, handlerError: unknown, saved = false;
    const order: string[] = [];
    await fixture(t, async (req, res) => {
      try {
        assert.equal(req.headers.authorization, 'Bearer private-fixture-key');
        if (req.method === 'POST') {
          creates++;
          order.push('submit');
          assert.equal(req.headers['x-video-operation'], 'image-to-video');
          assert.equal(req.headers['x-video-pricing-version'], 'matching-quote');
          assert.equal(req.headers['idempotency-key'], 'fixture-shot-unique');
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const form = await new Request('http://fixture', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
          assert.equal(form.get('model'), 'seedance-2.0-mini');
          assert.equal(form.get('seconds'), '5');
          assert.equal(form.get('size'), null);
          assert.equal(form.get('ratio'), null);
          assert.equal(form.get('resolution'), '720p');
          assert.equal(form.get('aspect_ratio'), size === '720x1280' ? '9:16' : '16:9');
          assert.equal(form.get('generate_audio'), 'false');
          const image = form.get('input_reference') as File;
          assert.equal(image.type, 'image/png');
          assert.deepEqual(Buffer.from(await image.arrayBuffer()), reference);
          res.statusCode = 202;
          res.end(JSON.stringify({ id: 'fixture-job', status: 'queued', seconds: '5' }));
        } else {
          reads++;
          assert.equal(saved, true, 'persist ID before polling or download');
          assert.equal(req.headers['x-video-operation'], undefined);
          assert.equal(req.headers['x-video-pricing-version'], undefined);
          order.push(req.url?.endsWith('/content') ? 'download' : 'poll');
          if (req.url?.endsWith('/content')) res.end(mp4);
          else res.end(JSON.stringify({ id: 'fixture-job', status: 'completed', seconds: '5' }));
        }
      } catch (error) { handlerError = error; res.statusCode = 500; res.end('{}'); }
    }, async input => {
      const result = await generateOriginalClip({ ...input, config: { ...input.config, size }, idempotencyKey: 'fixture-shot-unique',
        onSubmitted: async id => { assert.equal(id, 'fixture-job'); saved = true; order.push('save'); } });
      assert.deepEqual(result.bytes, mp4);
    }, async (req, res) => {
      try {
        order.push('quote');
        assert.equal(req.method, 'POST');
        assert.equal(req.headers.authorization, 'Bearer private-fixture-key');
        assert.equal(req.headers['content-type'], 'application/json');
        assert.equal(req.headers['x-video-operation'], undefined);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const params = JSON.parse(Buffer.concat(chunks).toString());
        assert.deepEqual(params, { model: 'seedance-2.0-mini', operation: 'image-to-video', resolution: '720p', duration_seconds: 5 });
        assert.equal(params.amount, undefined, 'local compute price is never passed to the gateway');
        res.end(JSON.stringify({ ...params, pricing_version: 'matching-quote', expires_at: new Date(Date.now() + 60000).toISOString() }));
      } catch (error) { handlerError = error; res.statusCode = 500; res.end('{}'); }
    });
    assert.equal(handlerError, undefined);
    assert.equal(creates, 1);
    assert.equal(reads, 2);
    assert.deepEqual(order, ['quote', 'submit', 'save', 'poll', 'download']);
  });
}

test('other models retain their original multipart protocol', async t => {
  let handlerError: unknown;
  await fixture(t, async (req, res) => {
    try {
      assert.equal(req.headers['x-video-operation'], undefined);
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const form = await new Request('http://fixture', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
        assert.deepEqual([...form.keys()].sort(), ['input_reference', 'model', 'prompt', 'seconds', 'size']);
        res.end(JSON.stringify({ id: 'fixture-job', status: 'completed' }));
      } else res.end(mp4);
    } catch (error) { handlerError = error; res.statusCode = 500; res.end('{}'); }
  }, async input => {
    await generateOriginalClip({ ...input, config: { ...input.config, model: 'fixture-video' } });
  });
  assert.equal(handlerError, undefined);
});

for (const scenario of [
  { status: 400, code: 'invalid_request_error', message: 'resolution is required', dispatch: '', rejected: true, reason: /分辨率 resolution/ },
  { status: 400, code: 'invalid_request_error', message: 'X-Video-Operation must be text-to-video or image-to-video', dispatch: '', rejected: true, reason: /操作类型/ },
  { status: 422, code: 'unsupported_spec', message: 'Invalid ratio', dispatch: '', rejected: true, reason: /画面比例/ },
  { status: 409, code: 'video_pricing_changed', message: 'Video pricing or request parameters changed; obtain a new quote before submitting', dispatch: 'rejected', rejected: true, reason: /有效报价/ },
  { status: 409, code: 'video_pricing_changed', message: 'Video pricing or request parameters changed; obtain a new quote before submitting', dispatch: '', rejected: false, reason: /有效报价/ },
  { status: 409, code: 'invalid_request_error', message: 'unknown conflict', dispatch: 'rejected', rejected: false, reason: /提交结果尚不明确/ },
  { status: 503, code: 'video_pricing_changed', message: 'unknown outage', dispatch: 'rejected', rejected: false, reason: /提交结果尚不明确/ },
]) {
  test('submission diagnostics and rejection safety: ' + JSON.stringify(scenario), async t => {
    let requests = 0, submitted = 0;
    await fixture(t, (req, res) => {
      requests++; req.resume();
      res.writeHead(scenario.status, { 'x-request-id': 'request-fixture-123', 'x-video-dispatch': scenario.dispatch });
      res.end(JSON.stringify({ error: { code: scenario.code, message: scenario.message } }));
    }, async input => {
      await assert.rejects(() => generateOriginalClip({ ...input, onSubmitted: async () => { submitted++; } }), error => {
        assert.ok(error instanceof VideoProviderError);
        assert.equal(error.code, 'VIDEO_PROVIDER_HTTP_ERROR');
        assert.equal(error.upstreamCode, scenario.code);
        assert.equal(error.httpStatus, scenario.status);
        assert.equal(error.submissionRejected, scenario.rejected);
        assert.match(error.message, scenario.reason);
        assert.equal(error.upstreamRequestId, 'request-fixture-123');
        assert.match(error.message, /request-fixture-123/);
        return true;
      });
    });
    assert.equal(requests, 1, 'paid POST must never auto-retry, even if explicitly rejected');
    assert.equal(submitted, 0);
  });
}

for (const scenario of [
  { status: 400, message: 'Decode video pricing request (maximum 4096 bytes): json: unknown field "generate_audio"', reason: /不支持.*generate_audio/ },
  { status: 400, message: 'private-fixture-key prompt=https://private.example/product', reason: /报价请求被拒绝/ },
  { status: 401, message: 'secret authorization response', reason: /密钥或接口权限/ },
  { status: 403, message: 'secret permission response', reason: /密钥或接口权限/ },
  { status: 429, message: 'secret rate limit response', reason: /限流.*稍后/ },
  { status: 503, message: 'secret unavailable response', reason: /暂时不可用.*稍后/ },
]) {
  test('quote diagnostics distinguish request, permission and transient failures: ' + scenario.status + ':' + scenario.message, async t => {
    let quotes = 0, creates = 0, starts = 0;
    await fixture(t, (req, res) => { creates++; req.resume(); res.end('{}'); }, async input => {
      await assert.rejects(() => generateOriginalClip({ ...input, config: { ...input.config, audioMode: 'model-native' }, onSubmitting: () => { starts++; } }), error => {
        assert.ok(error instanceof VideoProviderError);
        assert.equal(error.stage, 'quote');
        assert.equal(error.httpStatus, scenario.status);
        assert.equal(error.code, scenario.status === 400 ? 'VIDEO_PRICING_REQUEST_INVALID' : 'VIDEO_PROVIDER_HTTP_ERROR');
        assert.equal(error.upstreamCode, 'invalid_request_error');
        assert.equal(error.upstreamRequestId, 'pricing-request-fixture-123');
        assert.match(error.message, /尚未提交视频生成/);
        assert.match(error.message, scenario.reason);
        assert.doesNotMatch(error.message, /private-fixture-key|private[.]example|prompt=|secret|重新获取报价后重试/);
        if (scenario.status === 400) assert.match(error.message, /重复获取相同报价无法解决/);
        assert.equal(error.submissionRejected, false);
        return true;
      });
    }, (req, res) => {
      quotes++; req.resume();
      res.writeHead(scenario.status, { 'x-request-id': 'pricing-request-fixture-123' });
      res.end(JSON.stringify({ error: { message: scenario.message }, type: 'invalid_request_error' }));
    });
    assert.deepEqual({ quotes, creates, starts }, { quotes: 1, creates: 0, starts: 0 });
  });
}

test('unknown upstream messages, codes and credential-like request IDs are not persisted', async t => {
  await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(400, { 'x-request-id': 'private-fixture-key' });
    res.end(JSON.stringify({ error: { code: 'private-fixture-key', message: 'private-fixture-key prompt=https://private.example/product' } }));
  }, async input => {
    await assert.rejects(() => generateOriginalClip(input), error => {
      assert.ok(error instanceof VideoProviderError);
      assert.equal(error.upstreamCode, undefined);
      assert.equal(error.upstreamRequestId, undefined);
      assert.doesNotMatch(error.message, /private-fixture-key|private\.example|prompt=/);
      return true;
    });
  });
});

test('saved Seedance jobs resume without quote acquisition or resubmission', async t => {
  let creates = 0;
  await fixture(t, (req, res) => {
    req.resume();
    if (req.method === 'POST') { creates++; res.statusCode = 500; res.end('{}'); }
    else if (req.url?.endsWith('/content')) res.end(mp4);
    else res.end(JSON.stringify({ id: 'paid-job', status: 'completed', seconds: 5 }));
  }, async input => {
    const result = await generateOriginalClip({ ...input, existingJobId: 'paid-job' });
    assert.equal(result.providerJobId, 'paid-job');
  });
  assert.equal(creates, 0);
});

for (const scenario of [
  { name: 'HTTP 503', status: 503, value: { error: { code: 'rate_limit_exceeded', message: 'private-fixture-key' } } },
  { name: 'missing version', status: 200, value: {} },
  { name: 'empty version', status: 200, value: { pricing_version: '' } },
  { name: 'invalid header token', status: 200, value: { pricing_version: 'unsafe\r\nsecret' } },
  { name: 'expired quote', status: 200, value: { pricing_version: 'secret-quote', expires_at: '2020-01-01T00:00:00Z' } },
  { name: 'invalid expiry', status: 200, value: { pricing_version: 'secret-quote', expires_at: 'invalid' } },
  { name: 'wrong duration', status: 200, value: { pricing_version: 'secret-quote', duration_seconds: 8 } },
  { name: 'wrong model', status: 200, value: { pricing_version: 'secret-quote', model: 'seedance-2.0' } },
  { name: 'wrong operation', status: 200, value: { pricing_version: 'secret-quote', operation: 'text-to-video' } },
  { name: 'wrong resolution', status: 200, value: { pricing_version: 'secret-quote', resolution: '1080p' } },
]) {
  test('quote failure prevents any generation: ' + scenario.name, async t => {
    let creates = 0, quotes = 0, starts = 0;
    await fixture(t, (req, res) => { creates++; req.resume(); res.end('{}'); }, async input => {
      await assert.rejects(() => generateOriginalClip({ ...input, onSubmitting: () => { starts++; } }), error => {
        assert.ok(error instanceof VideoProviderError);
        assert.equal(error.stage, 'quote');
        assert.doesNotMatch(error.message, /private-fixture-key|secret-quote/);
        return true;
      });
    }, (req, res) => { quotes++; req.resume(); res.statusCode = scenario.status; res.end(JSON.stringify(scenario.value)); });
    assert.equal(quotes, 1); assert.equal(creates, 0); assert.equal(starts, 0);
  });
}

test('quote network failure is not an uncertain paid submission', async t => {
  let creates = 0;
  await fixture(t, (req, res) => { creates++; req.resume(); res.end('{}'); }, async input => {
    await assert.rejects(() => generateOriginalClip(input), error => error instanceof VideoProviderError &&
      error.stage === 'quote' && error.code === 'VIDEO_PROVIDER_CONNECTION_FAILED');
  }, (req) => { req.resume(); req.socket.destroy(); });
  assert.equal(creates, 0);
});

test('expiry is checked again after the final cancellation/heartbeat check', async t => {
  let creates = 0, checks = 0;
  await fixture(t, (req, res) => { creates++; req.resume(); res.end('{}'); }, async input => {
    await assert.rejects(() => generateOriginalClip({ ...input, onProgress: async () => {
      if (++checks === 2) await new Promise(resolve => setTimeout(resolve, 150));
    } }), error => error instanceof VideoProviderError && error.code === 'VIDEO_PRICING_EXPIRED');
  }, (req, res) => { req.resume(); res.end(JSON.stringify({ pricing_version: 'secret-quote', expires_at: new Date(Date.now() + 100).toISOString() })); });
  assert.equal(creates, 0);
});

for (const mode of ['submit', 'poll', 'resume']) {
  test('cancelled is terminal without downloading or resubmitting at ' + mode, async t => {
    let creates = 0, polls = 0, saved = '';
    await fixture(t, (req, res) => {
      req.resume();
      assert.ok(!req.url?.endsWith('/content'), 'cancelled job must not download');
      if (req.method === 'POST') creates++; else polls++;
      res.end(JSON.stringify({ id: 'cancelled-job', status: mode === 'submit' || req.method === 'GET' ? 'cancelled' : 'queued' }));
    }, async input => {
      await assert.rejects(() => generateOriginalClip({ ...input, ...(mode === 'resume' ? { existingJobId: 'cancelled-job', reference: Buffer.alloc(0), prompt: '' } : {}),
        onSubmitted: async id => { saved = id; } }), error => error instanceof VideoProviderError && error.code === 'VIDEO_PROVIDER_JOB_CANCELLED');
    }, (req, res) => {
      assert.notEqual(mode, 'resume', 'saved job must never acquire a quote');
      req.resume(); res.end(JSON.stringify({ pricing_version: 'fixture-version' }));
    });
    assert.equal(creates, mode === 'resume' ? 0 : 1);
    assert.equal(polls, mode === 'submit' ? 0 : 1);
    assert.equal(saved, mode === 'resume' ? '' : 'cancelled-job');
  });
}

test('paid POST disconnect never reacquires a quote or submits again', async t => {
  let creates = 0, quotes = 0;
  await fixture(t, req => { creates++; req.resume(); req.socket.destroy(); }, async input => {
    await assert.rejects(() => generateOriginalClip(input), error => error instanceof VideoProviderError && error.code === 'VIDEO_SUBMISSION_UNCERTAIN');
  }, (req, res) => { quotes++; req.resume(); res.end(JSON.stringify({ pricing_version: 'fixture-version' })); });
  assert.equal(creates, 1); assert.equal(quotes, 1);
});

test('invalid Seedance duration, image or size fails before acquiring any quote', async t => {
  let requests = 0;
  const unexpected: RequestListener = (req, res) => { requests++; req.resume(); res.end('{}'); };
  await fixture(t, unexpected, async input => {
    for (const seconds of [1, 3, 16, 4.5]) await assert.rejects(() => generateOriginalClip({ ...input, seconds }));
    await assert.rejects(() => generateOriginalClip({ ...input, reference: Buffer.from('not-a-png') }));
    await assert.rejects(() => generateOriginalClip({ ...input, reference: Buffer.alloc(10 * 1024 * 1024 + 1) }), /10 MiB/);
    await assert.rejects(() => generateOriginalClip({ ...input, config: { ...input.config, size: '1024x1024' as '720x1280' } }), /720p/);
  }, unexpected);
  assert.equal(requests, 0);
});

test('saved jobs bypass newly restricted submission parameters', async t => {
  let requests = 0;
  await fixture(t, (req, res) => {
    requests++; req.resume(); assert.equal(req.method, 'GET');
    if (req.url?.endsWith('/content')) res.end(mp4);
    else res.end(JSON.stringify({ id: 'legacy-three-seconds', status: 'completed', seconds: 3 }));
  }, async input => {
    await generateOriginalClip({ ...input, seconds: 3, reference: Buffer.alloc(0), prompt: '', existingJobId: 'legacy-three-seconds' });
  }, () => assert.fail('must not quote a saved job'));
  assert.equal(requests, 2);
});

for (const [model, seconds] of [['seedance-2.0-mini', 15], ['seedance-2.5', 30]] as const) {
  test('gateway quotes and submits exact supported duration for ' + model, async t => {
    let handlerError: unknown;
    await fixture(t, async (req, res) => {
      try {
        if (req.method === 'POST') {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const form = await new Request('http://fixture', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
          assert.equal(form.get('seconds'), String(seconds));
          assert.equal(form.get('model'), model);
          res.end(JSON.stringify({ id: 'duration-job', status: 'completed', seconds }));
        } else res.end(mp4);
      } catch (error) { handlerError = error; res.statusCode = 500; res.end('{}'); }
    }, async input => { await generateOriginalClip({ ...input, seconds, config: { ...input.config, model } }); }, async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const params = JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(params.model, model); assert.equal(params.duration_seconds, seconds);
        res.end(JSON.stringify({ ...params, pricing_version: 'duration-version' }));
      } catch (error) { handlerError = error; res.statusCode = 500; res.end('{}'); }
    });
    assert.equal(handlerError, undefined);
  });
}
