import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildGenerationPrompt, buildPromptParameters } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';
import { OpenAiCompatibleProvider, extractStructuredContent } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';

const product = {
  id: 'p-1',
  title: '轻盈防晒霜 SPF50+',
  categoryPath: ['美妆', '面部护肤', '防晒'],
  metrics: { gmv: 320000, sales: 8600, commissionRate: 12.5, conversionRate: 8.4, roi: 3.2, score: 92, growth: 18 },
  tags: ['高转化', '夏季'],
};

const video = {
  id: 'v-1',
  title: '夏季户外实测防晒',
  creatorName: '小美测货',
  platform: '抖音',
  views: 1200000,
  conversionRate: 7.6,
  durationSeconds: 38,
  reviewStatus: 'approved',
  tags: ['测评', '户外'],
};

test('素材信息分析不伪装成原视频视觉识别', () => {
  const prompt = buildGenerationPrompt({ taskType: 'frame-analysis', product, video, parameters: {} });
  assert.match(prompt.systemPrompt, /没有原视频、关键帧图片或原口播/);
  assert.match(prompt.systemPrompt, /必须返回空字符串/);
  assert.match(prompt.userPrompt, /"visualInputAvailable": false/);
  assert.match(prompt.userPrompt, /metadata-only/);
});

test('仅链接的源素材通过元数据进入提示词，无需伪造视频资产编号', () => {
  const prompt = buildGenerationPrompt({ taskType: 'frame-analysis', product, parameters: { sourceVideo: video } });
  assert.match(prompt.userPrompt, /夏季户外实测防晒/);
  assert.match(prompt.userPrompt, /小美测货/);
  assert.match(prompt.userPrompt, /"visualInputAvailable": false/);
});

test('Prompt Builder 契约：注入真实商品与视频上下文并强制 JSON 输出', () => {
  const prompt = buildGenerationPrompt({
    taskType: 'product-video',
    product,
    video,
    parameters: { style: '真实测评', count: 1 },
    promptVersion: 'v1',
  });

  assert.equal(prompt.expectJson, true);
  assert.match(prompt.systemPrompt, /只输出一个合法 JSON 对象/);
  assert.match(prompt.systemPrompt, /不得编造商品参数/);
  assert.match(prompt.userPrompt, /轻盈防晒霜 SPF50\+/);
  assert.match(prompt.userPrompt, /320000/);
  assert.match(prompt.userPrompt, /夏季户外实测防晒/);
  assert.match(prompt.userPrompt, /真实测评/);
  assert.match(prompt.userPrompt, /scriptHooks/);
  assert.match(prompt.userPrompt, /spokenScript/);
});

test('Prompt Builder 契约：storyboard 注入人工微调后的上游单帧分析', () => {
  const prompt = buildGenerationPrompt({
    taskType: 'storyboard',
    product,
    video,
    parameters: {
      frameIndex: 0,
      upstreamAnalysis: {
        scene: '明亮室内化妆台，镜头聚焦产品瓶身',
        hook: '底妆卡粉的姐妹先别走',
        direction: '用前后对比突出轻薄服帖',
      },
    },
  });

  assert.match(prompt.userPrompt, /upstreamAnalysis/);
  assert.match(prompt.userPrompt, /底妆卡粉的姐妹先别走/);
  assert.match(prompt.userPrompt, /用前后对比突出轻薄服帖/);
  assert.match(prompt.userPrompt, /shots/);
});

test('Prompt Builder 契约：batch-fission 明确变体数量与结构', () => {
  const prompt = buildGenerationPrompt({
    taskType: 'batch-fission',
    product,
    video,
    parameters: { count: 5 },
  });

  assert.match(prompt.userPrompt, /variants/);
  assert.match(prompt.userPrompt, /输出 5 个明显不同的变体/);
  assert.match(prompt.userPrompt, /publishCopy/);
});

test('Prompt Builder 契约：自定义提示词作为额外要求追加而不覆盖默认安全约束', () => {
  const parameters = buildPromptParameters(
    { taskType: 'storyboard', product, video, parameters: {} },
    { userPrompt: '额外强调价格优势' },
  );

  assert.match(String(parameters.systemPrompt), /只输出一个合法 JSON 对象/);
  assert.match(String(parameters.userPrompt), /额外要求/);
  assert.match(String(parameters.userPrompt), /额外强调价格优势/);
});

test('OpenAI 兼容协议契约：解析 Markdown JSON 代码块', () => {
  const result = extractStructuredContent('```json\n{"variants":[{"title":"A"}]}\n```');

  assert.deepEqual(result.parsed, { variants: [{ title: 'A' }] });
  assert.equal(result.text.includes('variants'), true);
});

test('OpenAI 兼容协议契约：非 JSON 内容保留纯文本', () => {
  const result = extractStructuredContent('这是一段普通文本，不是 JSON');

  assert.equal(result.parsed, undefined);
  assert.match(result.text, /普通文本/);
});

test('OpenAI 兼容协议契约：成功响应同时暴露 structured 与顶层字段', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      id: 'chatcmpl-test',
      choices: [{ message: { content: '{"title":"实测标题","scriptHooks":["钩子1"],"spokenScript":"口播","publishCopy":"发布文案","shots":[]}' } }],
      usage: { total_tokens: 1200 },
    }), { status: 200 })) as typeof fetch;

    const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://ai.example.test/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' });
    const result = await provider.generate({
      workspaceId: 'ws-1',
      taskId: 'task-1',
      taskType: 'product-video',
      provider: 'openai-compatible',
      model: 'gpt-4o-mini',
      inputReferences: {},
      parameters: {},
    });

    assert.equal(result.status, 'succeeded');
    assert.equal(result.providerRequestId, 'chatcmpl-test');
    const refs = result.outputReferences ?? {};
    assert.deepEqual(refs.structured, {
      title: '实测标题',
      scriptHooks: ['钩子1'],
      spokenScript: '口播',
      publishCopy: '发布文案',
      shots: [],
    });
    assert.equal(refs.title, '实测标题');
    assert.equal(result.costAmountNumber, undefined);
    assert.equal(result.costCurrency, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI 兼容协议契约：HTTP 错误带可重试错误码且不抛出', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: 'rate limit exceeded' } }), { status: 429 })) as typeof fetch;

    const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://ai.example.test', apiKey: 'sk-test', model: 'gpt-4o-mini', maxRetries: 0 });
    const result = await provider.generate({
      workspaceId: 'ws-1',
      taskId: 'task-2',
      taskType: 'storyboard',
      provider: 'openai-compatible',
      model: 'gpt-4o-mini',
      inputReferences: {},
      parameters: {},
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.metadata?.errorCode, 'AI_PROVIDER_RETRYABLE_ERROR');
    assert.equal(result.metadata?.httpStatus, 429);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI 兼容协议契约：404 明确指出聊天端点配置问题且不泄露查询参数', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 })) as typeof fetch;

    const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://ai.example.test/v1', apiKey: 'sk-test', model: 'gpt-4o-mini', maxRetries: 0 });
    const result = await provider.generate({
      workspaceId: 'ws-1', taskId: 'task-404', taskType: 'frame-analysis', provider: 'openai-compatible',
      model: 'gpt-4o-mini', inputReferences: {}, parameters: {},
    });

    assert.equal(result.status, 'failed');
    assert.match(String(result.metadata?.errorMessage), /聊天接口/);
    assert.equal(result.metadata?.endpoint, 'https://ai.example.test/v1/chat/completions');
    assert.equal(String(result.metadata?.errorMessage).includes('secret'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI 兼容协议契约：空内容返回 AI_PROVIDER_EMPTY_CONTENT', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 })) as typeof fetch;

    const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://ai.example.test', apiKey: 'sk-test', model: 'gpt-4o-mini', maxRetries: 0 });
    const result = await provider.generate({
      workspaceId: 'ws-1',
      taskId: 'task-3',
      taskType: 'frame-analysis',
      provider: 'openai-compatible',
      model: 'gpt-4o-mini',
      inputReferences: {},
      parameters: {},
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.metadata?.errorCode, 'AI_PROVIDER_EMPTY_CONTENT');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI 兼容协议契约：使用 messages 参数时尊重角色与顺序', async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody = '';
  try {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"result":"ok"}' } }] }), { status: 200 });
    }) as typeof fetch;

    const provider = new OpenAiCompatibleProvider({ baseUrl: 'https://ai.example.test', apiKey: 'sk-test', model: 'gpt-4o-mini' });
    await provider.generate({
      workspaceId: 'ws-1',
      taskId: 'task-4',
      taskType: 'storyboard',
      provider: 'openai-compatible',
      model: 'gpt-4o-mini',
      inputReferences: {},
      parameters: {
        messages: [
          { role: 'system', content: '系统指令' },
          { role: 'user', content: '用户问题' },
        ],
      },
    });

    const body = JSON.parse(capturedBody) as { messages: Array<{ role: string; content: string }> };
    assert.deepEqual(body.messages, [
      { role: 'system', content: '系统指令' },
      { role: 'user', content: '用户问题' },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
