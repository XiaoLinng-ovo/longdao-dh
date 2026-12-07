import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { withChatRequestDeadline } from '../apps/server/src/infrastructure/ai-providers/chat-transport.ts';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import { RequestTimeoutError } from '../apps/server/src/infrastructure/request-deadline.ts';
import { describeAiNetworkFailure } from '../apps/server/src/infrastructure/ai-providers/network-failure.ts';

test('header timeout diagnostics do not mislabel a long generation as invalid connection configuration', () => {
  const cause = Object.assign(new Error('headers timeout'), { code: 'UND_ERR_HEADERS_TIMEOUT' });
  const failure = describeAiNetworkFailure(new TypeError('fetch failed', { cause }), 'https://fixture.invalid/v1/chat/completions',
    { timedOut: false, timeoutMs: 600000, phase: 'request' });
  assert.equal(failure.networkCode, 'UND_ERR_HEADERS_TIMEOUT');
  assert.match(failure.message, /上游执行结果未知/);
  assert.doesNotMatch(failure.message, /请联系管理员检查/);
});

test('real provider survives ambient header timeout without changing unrelated fetches', async t => {
  let posts = 0;
  const server = createServer((req, res) => {
    req.resume();
    if (req.method === 'POST') posts++;
    const timer = setTimeout(() => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'local fixture' } }] }));
    }, 1600);
    res.on('close', () => clearTimeout(timer));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const original = getGlobalDispatcher();
  const ambient = new Agent({ headersTimeout: 30 });
  setGlobalDispatcher(ambient);
  t.after(async () => {
    setGlobalDispatcher(original);
    await ambient.destroy();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  await assert.rejects(fetch(url), (error: any) => error.cause?.code === 'UND_ERR_HEADERS_TIMEOUT');
  const provider = new OpenAiCompatibleProvider({ baseUrl: url, apiKey: 'offline-only', model: 'fixture' });
  const result = await provider.generate({ workspaceId: 'fixture', taskId: 'fixture', taskType: 'storyboard', inputReferences: {},
    parameters: { creativeEfficiencyVersion: 1, userPrompt: 'local fixture' } });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.metadata?.timeoutMs, 600000);
  assert.equal(posts, 1);
  assert.equal(getGlobalDispatcher(), ambient);
});

test('dedicated transport still bounds both silent headers and stalled response bodies', async t => {
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === '/body') { res.writeHead(200); res.write('partial'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  for (const path of ['/headers', '/body']) {
    await assert.rejects(withChatRequestDeadline(80, async (signal, transport) => {
      const response = await fetch(url + path, { ...transport, signal });
      return response.text();
    }), RequestTimeoutError);
  }
});
