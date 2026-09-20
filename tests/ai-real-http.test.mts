import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';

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
    assert.match(captured[0].body, /fake-model-a/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
