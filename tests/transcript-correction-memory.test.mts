import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractConfirmedNameRules } from '../apps/server/src/modules/transcript-correction-memory.ts';
import { proofreadTranscript, type Transcript } from '../apps/server/src/skills/transcript-proofread/index.ts';

const transcript = (text: string): Transcript => ({ segments: [{ start: 0, end: 2, text }] });
const product = { id: 'product', brand: '三资堂', title: '噗噗高光棒' };
const rule = { id: 'rule', productId: product.id, original: '杉资堂', corrected: '三资堂' };

test('learns the full catalog name instead of an unsafe one-character replacement', () => {
  assert.deepEqual(extractConfirmedNameRules(transcript('杉资堂的高光棒'), transcript('三资堂的高光棒'), product),
    [{ original: '杉资堂', corrected: '三资堂' }]);
  assert.deepEqual(extractConfirmedNameRules(transcript('这个噗噗高光帮好用'), transcript('这个噗噗高光棒好用'), product),
    [{ original: '噗噗高光帮', corrected: '噗噗高光棒' }]);
});

test('does not promote arbitrary rewrites, numbers, shade changes, negations or unsupported names', () => {
  for (const [before, after] of [
    ['这个很好用', '这个非常好用'], ['只要19元', '只要29元'], ['01号色', '02号色'],
    ['这个不掉粉', '这个掉粉'], ['华息子高光', '花西子高光'],
    ['杉资堂的只要19元', '三资堂的只要29元'], ['杉资堂不会掉粉', '三资堂会掉粉'],
    ['杉资堂今天有活动', '三资堂明天没有活动'],
  ]) assert.deepEqual(extractConfirmedNameRules(transcript(before), transcript(after), product), []);
  assert.deepEqual(extractConfirmedNameRules(transcript('杉资堂'), transcript('三资堂'), null), []);
});

test('splits, deletes and retiming are recorded but do not yield reusable rules', () => {
  const before = transcript('杉资堂高光'), after = transcript('三资堂高光');
  after.segments[0].end = 2.1;
  assert.deepEqual(extractConfirmedNameRules(before, after, product), []);
  assert.deepEqual(extractConfirmedNameRules(before, { segments: [] }, product), []);
});

test('applies learned names without a model and keeps the original ASR and timestamps', async () => {
  const raw = transcript('杉资堂的01号高光，不掉粉，只要19元'), before = structuredClone(raw);
  const result = await proofreadTranscript({ workspaceId: 'workspace', taskId: 'task', product, transcript: raw }, { learnedCorrections: [rule] });
  assert.equal(result.transcript.text, '三资堂的01号高光，不掉粉，只要19元');
  assert.equal(result.report.corrections[0].basis, 'memory');
  assert.equal(result.transcript.segments[0].end, 2);
  assert.deepEqual(raw, before);
});

test('memory is product-scoped and must still match the current catalog canonical name', async () => {
  for (const target of [{ ...product, id: 'other-product' }, { ...product, brand: '其他品牌' }, undefined]) {
    const result = await proofreadTranscript({ workspaceId: 'workspace', taskId: 'task', product: target, transcript: transcript('杉资堂的高光') }, { learnedCorrections: [rule] });
    assert.equal(result.transcript.text, '杉资堂的高光');
  }
});

test('conflicting aliases and claim-changing rules are never applied', async () => {
  const result = await proofreadTranscript({ workspaceId: 'workspace', taskId: 'task', product, transcript: transcript('杉资堂的高光') }, {
    learnedCorrections: [rule, { ...rule, id: 'conflict', corrected: product.title }],
  });
  assert.equal(result.transcript.text, '杉资堂的高光');
  const numeric = await proofreadTranscript({ workspaceId: 'workspace', taskId: 'task', product: { ...product, title: '02号' }, transcript: transcript('01号') }, {
    learnedCorrections: [{ ...rule, original: '01号', corrected: '02号' }],
  });
  assert.equal(numeric.transcript.text, '01号');
});

test('learned aliases are applied once, not chained into other aliases', async () => {
  const result = await proofreadTranscript({ workspaceId: 'workspace', taskId: 'task', product: { ...product, title: '杉资堂' }, transcript: transcript('山资堂') }, {
    learnedCorrections: [{ ...rule, original: '山资堂', corrected: '杉资堂' }, rule],
  });
  assert.equal(result.transcript.text, '杉资堂');
});

test('model cannot revert learned names and reports the rejected candidate honestly', async () => {
  const result = await proofreadTranscript({ workspaceId: 'workspace', taskId: 'task', product, transcript: transcript('杉资堂高光') }, {
    learnedCorrections: [rule], provider: { name: 'fixture', capabilities: { taskTypes: [] }, generate: async request => {
      const prompt = JSON.parse(String(request.parameters.userPrompt));
      assert.equal(prompt.segments[0].text, '三资堂高光');
      return { status: 'succeeded', outputReferences: { structured: { corrections: [{ index: 0, original: '三资堂高光',
        corrected: '杉资堂高光', basis: 'language', confidence: 1 }], issues: [] } } };
    } },
  });
  assert.equal(result.transcript.text, '三资堂高光');
  assert.equal(result.report.issues.length, 1);
});
