import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  extractStructuredOutput,
  fissionVariantsFromOutput,
  productVideoContentFromOutput,
} from '../apps/server/src/workers/generation-output.ts';

const parameters = {
  count: 3,
  analysis: {
    hook: '真实场景开箱',
    direction: '测评对比',
    reason: '真实可信，利于转化',
  },
};

test('生成 Worker 契约：优先提取 outputReferences.structured', () => {
  const structured = extractStructuredOutput({
    outputReferences: {
      text: '原始文本',
      content: '原始文本',
      structured: { title: 'AI 标题', scriptHooks: ['钩子'] },
    },
  });

  assert.deepEqual(structured, { title: 'AI 标题', scriptHooks: ['钩子'] });
});

test('生成 Worker 契约：兼容 Provider 顶层直出字段', () => {
  const structured = extractStructuredOutput({
    outputReferences: {
      text: '原始文本',
      content: '原始文本',
      structured: null,
      title: 'AI 标题',
      spokenScript: 'AI 口播',
    },
  });

  assert.deepEqual(structured, { title: 'AI 标题', spokenScript: 'AI 口播' });
});

test('生成 Worker 契约：无结构化输出时返回 null', () => {
  assert.equal(extractStructuredOutput({ outputReferences: { text: '纯文本' } }), null);
  assert.equal(extractStructuredOutput({}), null);
});

test('生成 Worker 契约：裂变优先使用模型 variants 并可补足数量', () => {
  const variants = fissionVariantsFromOutput(
    {
      variants: [
        {
          title: 'AI 变体 1',
          scriptHooks: ['模型钩子 A', '模型钩子 B'],
          spokenScript: '模型口播 1',
          publishCopy: '模型发布文案 1',
          copyrightHint: '模型版权提示',
        },
      ],
      copyrightHint: '整体版权提示',
    },
    parameters,
    3,
  );

  assert.equal(variants.length, 3);
  assert.equal(variants[0].title, 'AI 变体 1');
  assert.deepEqual(variants[0].scriptHooks, ['模型钩子 A', '模型钩子 B']);
  assert.equal(variants[0].spokenScript, '模型口播 1');
  assert.equal(variants[0].copyrightHint, '模型版权提示');
  // 不足部分用规则模板补齐，保证落库条目完整。
  assert.equal(variants[1].spokenScript.length > 0, true);
  assert.equal(variants[2].scriptHooks.length > 0, true);
});

test('生成 Worker 契约：无 AI 输出时裂变完全回退规则模板', () => {
  const variants = fissionVariantsFromOutput(null, parameters, 2);

  assert.equal(variants.length, 2);
  assert.ok(variants[0].scriptHooks[0].length > 0);
  assert.match(variants[0].publishCopy, /测评对比/);
  assert.match(variants[0].copyrightHint, /授权/);
});

test('生成 Worker 契约：无 AI 输出时多条裂变素材必须真正差异化', () => {
  const variants = fissionVariantsFromOutput(null, parameters, 4);

  assert.equal(variants.length, 4);
  const signatures = variants.map((item) => JSON.stringify([item.title, item.scriptHooks, item.spokenScript, item.publishCopy]));
  assert.equal(new Set(signatures).size, 4, '每条裂变素材的内容签名必须唯一');
  for (const item of variants) {
    assert.ok(item.scriptHooks.length > 0);
    assert.ok(item.spokenScript.length > 0);
    assert.ok(item.publishCopy.length > 0);
  }
});

test('生成 Worker 契约：商品视频优先使用模型标题/脚本/口播/分镜', () => {
  const content = productVideoContentFromOutput(
    {
      title: 'AI 商品视频标题',
      durationSeconds: 45,
      scriptHooks: ['AI 钩子'],
      spokenScript: 'AI 口播脚本',
      publishCopy: 'AI 发布文案',
      shots: [{ index: 1, timeRange: '0-3s', visual: '特写' }],
    },
    parameters,
  );

  assert.equal(content.title, 'AI 商品视频标题');
  assert.equal(content.durationSeconds, 45);
  assert.deepEqual(content.scriptHooks, ['AI 钩子']);
  assert.equal(content.spokenScript, 'AI 口播脚本');
  assert.equal(content.publishCopy, 'AI 发布文案');
  assert.equal(content.shots.length, 1);
});

test('生成 Worker 契约：商品视频缺失字段回退规则模板', () => {
  const content = productVideoContentFromOutput(null, parameters);

  assert.equal(content.title, '商品专属演示视频');
  assert.equal(content.durationSeconds, null);
  assert.equal(content.scriptHooks[0], '真实场景开箱');
  assert.deepEqual(content.shots, []);
});
