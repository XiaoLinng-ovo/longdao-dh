import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { probeOpenAiModels } from '../apps/server/src/modules/ai-models.ts';

async function withHttpServer(
  handler: http.RequestListener,
  run: (baseUrl: string) => Promise<void>,
) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('连接检测读取 OpenAI 兼容模型列表并带上已保存的鉴权信息', async () => {
  let requestUrl = '';
  let authorization = '';
  await withHttpServer((req, res) => {
    requestUrl = req.url ?? '';
    authorization = req.headers.authorization ?? '';
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      data: [
        { id: 'model-a', owned_by: 'provider-a', created: 123 },
        { id: 'model-b' },
        { object: 'model-without-id' },
      ],
    }));
  }, async (baseUrl) => {
    const result = await probeOpenAiModels(`${baseUrl}/gateway/`, 'sk-saved-key', 1000);
    assert.equal(requestUrl, '/gateway/v1/models');
    assert.equal(authorization, 'Bearer sk-saved-key');
    assert.equal(result.models.length, 2);
    assert.deepEqual(result.models[0], { id: 'model-a', ownedBy: 'provider-a', created: 123 });
    assert.deepEqual(result.models[1], { id: 'model-b', ownedBy: null, created: null });
    assert.equal(typeof result.durationMs, 'number');
  });
});

test('连接检测将鉴权失败转换为明确诊断', async () => {
  await withHttpServer((req, res) => {
    req.resume();
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'invalid key' } }));
  }, async (baseUrl) => {
    await assert.rejects(
      () => probeOpenAiModels(baseUrl, 'invalid-key', 1000),
      (error: unknown) => error instanceof HttpError
        && error.statusCode === 502
        && error.code === 'AI_MODEL_TEST_AUTH_FAILED'
        && error.message.includes('API Key 无效或无权限（HTTP 401）'),
    );
  });
});

test('连接检测将非 JSON 成功响应转换为接口格式诊断', async () => {
  await withHttpServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html>gateway</html>');
  }, async (baseUrl) => {
    await assert.rejects(
      () => probeOpenAiModels(baseUrl, 'test-key', 1000),
      (error: unknown) => error instanceof HttpError
        && error.statusCode === 502
        && error.code === 'AI_MODEL_TEST_INVALID_RESPONSE'
        && error.message.includes('非 JSON 响应'),
    );
  });
});

test('连接检测在模型接口无响应时返回明确的超时诊断', async () => {
  await withHttpServer((req) => {
    req.resume();
  }, async (baseUrl) => {
    await assert.rejects(
      () => probeOpenAiModels(baseUrl, 'test-key', 1000),
      (error: unknown) => error instanceof HttpError
        && error.statusCode === 504
        && error.code === 'AI_MODEL_TEST_TIMEOUT'
        && error.message.includes('请求超时（1 秒）'),
    );
  });
});

test('连接检测提取建立连接超时的底层错误码', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('internal diagnostic'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
  });
  await assert.rejects(
    () => probeOpenAiModels('https://gateway.example', 'test-key', 1000),
    (error: unknown) => error instanceof HttpError
      && error.statusCode === 504
      && error.code === 'AI_MODEL_TEST_TIMEOUT'
      && /gateway.example.*建立连接超时.*UND_ERR_CONNECT_TIMEOUT/.test(error.message)
      && !error.message.includes('internal diagnostic'),
  );
});

test('证书验证失败时不重试，也不记录原始错误或 URL 密钥', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    const tlsError = Object.assign(new Error('internal diagnostic with test-secret'), { code: 'CERT_HAS_EXPIRED' });
    throw new TypeError('fetch failed', { cause: new AggregateError([tlsError]) });
  });
  const provider = new OpenAiCompatibleProvider({
    baseUrl: 'https://gateway.example/private-path', apiKey: 'test-secret', model: 'vision-fixture', maxRetries: 2,
  });
  const result = await provider.generate({
    workspaceId: 'ws-1', taskId: 'task-tls', taskType: 'frame-analysis',
    provider: 'openai-compatible', model: 'vision-fixture', inputReferences: {}, parameters: {},
  });
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(result.status, 'failed');
  assert.equal(result.metadata?.errorCode, 'AI_PROVIDER_NETWORK_ERROR');
  assert.equal(result.metadata?.networkCode, 'CERT_HAS_EXPIRED');
  assert.equal(result.metadata?.gateway, 'gateway.example');
  assert.equal(result.metadata?.attempts, 1);
  assert.doesNotMatch(JSON.stringify(result), /test-secret|private-path|internal diagnostic/);
});

test('读取模型响应中断时保留已收到的 HTTP 状态和底层错误码', async () => {
  await withHttpServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-length': 100 });
      res.end('{');
      res.socket?.end();
    });
  }, async (baseUrl) => {
    const provider = new OpenAiCompatibleProvider({ baseUrl, apiKey: 'test-secret', model: 'vision-fixture', maxRetries: 0 });
    const result = await provider.generate({
      workspaceId: 'ws-1', taskId: 'task-truncated', taskType: 'frame-analysis',
      provider: 'openai-compatible', model: 'vision-fixture', inputReferences: {}, parameters: {},
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.metadata?.phase, 'response');
    assert.equal(result.metadata?.httpStatus, 200);
    assert.equal(result.metadata?.networkCode, 'UND_ERR_SOCKET');
  });
});

test('参考视频分析默认省略 temperature，新模型和旧模型均使用网关默认值', async () => {
  const requests: Array<Record<string, unknown>> = [];
  await withHttpServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body) as Record<string, unknown>;
      requests.push(payload);
      const hasTemperature = Object.hasOwn(payload, 'temperature');
      res.writeHead(hasTemperature ? 400 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(hasTemperature
        ? { error: { message: 'temperature is unsupported with active reasoning' } }
        : { choices: [{ message: { content: '{"scene":"test scene"}' } }] }));
    });
  }, async (baseUrl) => {
    const models = ['gpt-6.1-sol', 'gpt-6.2-sol', 'new-model-alias'];
    for (const model of models) {
      const provider = new OpenAiCompatibleProvider({ baseUrl, apiKey: 'test-secret', model, maxRetries: 0 });
      const result = await provider.generate({
        workspaceId: 'ws-1', taskId: 'task-default-temperature', taskType: 'frame-analysis',
        provider: 'openai-compatible', model, inputReferences: {}, parameters: { temperature: 0.7 },
      });
      assert.equal(result.status, 'succeeded', model);
    }
    assert.deepEqual(requests.map(payload => payload.model), models);
    for (const payload of requests) assert.equal(Object.hasOwn(payload, 'temperature'), false);
  });
});

test('只有适配器明确支持且显式配置有效值时才发送 temperature', async () => {
  const requests: Array<Record<string, unknown>> = [];
  await withHttpServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
  }, async (baseUrl) => {
    const cases = [
      { config: { temperature: 0.7 }, expected: undefined },
      { config: { supportsTemperature: false, temperature: 0.7 }, expected: undefined },
      { config: { supportsTemperature: true }, expected: undefined },
      { config: { supportsTemperature: true, temperature: Number.NaN }, expected: undefined },
      { config: { supportsTemperature: true, temperature: 2.1 }, expected: undefined },
      { config: { supportsTemperature: true, temperature: 0 }, expected: 0 },
      { config: { supportsTemperature: true, temperature: 0.4 }, expected: 0.4 },
    ];
    for (const [index, { config, expected }] of cases.entries()) {
      const model = 'sampler-fixture';
      const provider = new OpenAiCompatibleProvider({ baseUrl, apiKey: 'test-secret', model, maxRetries: 0, ...config });
      const result = await provider.generate({
        workspaceId: 'ws-1', taskId: 'task-explicit-temperature', taskType: 'storyboard',
        provider: 'openai-compatible', model, inputReferences: {}, parameters: {},
      });
      assert.equal(result.status, 'succeeded');
      assert.equal(Object.hasOwn(requests[index], 'temperature'), expected !== undefined);
      assert.equal(requests[index].temperature, expected);
    }
    assert.equal(requests.length, cases.length);
  });
});

for (const recover of [false, true]) {
  test(`模型 503 ${recover ? '短暂故障重试后恢复' : '重试耗尽后提示企业管理员检查专属配置'}`, async () => {
    let attempts = 0;
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        attempts += 1;
        const success = recover && attempts === 2;
        res.writeHead(success ? 200 : 503, { 'content-type': 'application/json' });
        res.end(JSON.stringify(success
          ? { choices: [{ message: { content: '{"scene":"真实画面分析"}' } }] }
          : { error: { message: 'Service temporarily unavailable' } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    try {
      const provider = new OpenAiCompatibleProvider({
        baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'test-secret', model: 'vision-fixture', maxRetries: 2,
      });
      const result = await provider.generate({
        workspaceId: 'ws-1', taskId: 'task-503', taskType: 'frame-analysis',
        provider: 'openai-compatible', model: 'vision-fixture', inputReferences: {}, parameters: {},
      });
      assert.equal(result.status, recover ? 'succeeded' : 'failed');
      assert.equal(attempts, recover ? 2 : 3);
      assert.equal(result.metadata?.attempts, attempts);
      if (recover) {
        assert.equal(result.outputReferences?.scene, '真实画面分析');
      } else {
        assert.equal(result.metadata?.errorCode, 'AI_PROVIDER_RETRYABLE_ERROR');
        assert.equal(result.metadata?.httpStatus, 503);
        assert.match(String(result.metadata?.errorMessage), /vision-fixture.*HTTP 503.*3 次.*企业管理员.*企业 AI 配置/);
        assert.ok(!String(result.metadata?.errorMessage).includes('test-secret'));
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}

test('OpenAI 兼容 Provider 真实发起 HTTP 请求并解析结构化输出', async () => {
  const captured: Array<{ url?: string; auth?: string; body: string }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      captured.push({ url: req.url, auth: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'real-http-1',
        choices: [{ message: { content: JSON.stringify({ title: '真实 HTTP 标题', shots: [{ index: 1 }] }) } }],
        usage: { total_tokens: 500 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  try {
    const provider = new OpenAiCompatibleProvider({
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKey: 'sk-real-test',
      model: 'fake-model-a',
      maxRetries: 0,
    });
    const result = await provider.generate({
      workspaceId: 'ws-1', taskId: 'task-1', taskType: 'storyboard', provider: 'openai-compatible', model: 'fake-model-a',
      inputReferences: {}, parameters: { systemPrompt: 'system', userPrompt: 'user' },
    });
    assert.equal(result.status, 'succeeded');
    assert.equal(result.providerRequestId, 'real-http-1');
    assert.equal((result.outputReferences?.structured as { title: string }).title, '真实 HTTP 标题');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, '/v1/chat/completions');
    assert.equal(captured[0].auth, 'Bearer sk-real-test');
    const payload = JSON.parse(captured[0].body);
    assert.equal(payload.model, 'fake-model-a');
    assert.equal(Object.hasOwn(payload, 'temperature'), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
