import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { originalPrompt, validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalShotPrompt, originalShotPromptBody } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { nativeAudioDirection, COMPILED_ORIGINAL_EXECUTION_POLICY, compileSavedStoryboard } from '../apps/server/src/infrastructure/original-execution.ts';
import { generateOriginalPlans } from '../apps/server/src/workers/original-plans.ts';
import { productionVideoSuffix, requireOriginalProduction } from '../apps/server/src/infrastructure/original-production.ts';
import type { AiGenerateInput, AiProvider } from '../apps/server/src/infrastructure/ai-providers/types.ts';

const brief = { name: '水杯', appearance: '白色杯身黑色杯盖', facts: ['带杯盖'], prohibitedClaims: '禁止保证不漏水', imageAssetIds: [] };
const method = { hookPattern: '使用演示', pacing: '快节奏', demonstration: '打开杯盖', conversion: '查看细节', reusableTechniques: ['动作展示'], avoidCopying: ['原片人物'] };
const input: AiGenerateInput = { workspaceId: 'w', taskId: 't', taskType: 'storyboard', provider: 'fixture', model: 'fixture', inputReferences: {}, parameters: { productBrief: brief, creativeMethod: method, durationSeconds: 9 } };
function raw(): any {
  const shots = ['拿起杯子展示杯盖', '拧开杯盖展示杯口', '盖上杯盖放回桌面'].map((action, i) => ({ index: i + 1, durationSeconds: 3,
    visual: action, videoPrompt: action, voiceover: '看看杯盖', sellingPoint: '带杯盖', factIds: [1] }));
  return { title: '杯盖演示', creativeConcept: '拿起打开盖上', adaptationNotes: '全新动作', publishCopy: '', globalVisualAnchor: '错误旧锚点', shots,
    creativeBible: { id: 'bible', globalVisualAnchor: '统一木桌，左窗自然光，右下角键盘', product: { requiredFactIds: [1] },
      characters: [{ id: 'person', wardrobe: '白衬衫', identityDescription: '同一演示者' }],
      environments: [{ id: 'desk', layout: '杯子居中，键盘在右下角，窗户在左侧', props: [{ id: 'keyboard', description: '黑色键盘', position: '右下角' }],
        lightSources: [{ id: 'window', kind: 'daylight', position: '左侧', direction: '左向右' }] }] },
    storyTimeline: { beats: shots.map((s, i) => ({ id: 'beat-' + (i + 1), range: { startSeconds: i * 3, endSeconds: (i + 1) * 3 },
      purpose: 'demonstration', environmentId: 'desk', characterIds: ['person'], visual: s.visual, action: s.visual, factIds: [1],
      openingState: '杯子位于木桌中央', endingState: s.visual, camera: { framing: i === 1 ? 'close-up' : 'medium', movement: 'track', speed: 'fast', target: '杯盖' } })),
      sellingPointCoverage: [{ factId: 1, beatIds: ['beat-1', 'beat-2', 'beat-3'], demonstrationAction: '拧开并盖上杯盖', expectedVisibleEvidence: '杯盖与杯身分离后重新连接' }] },
    continuityContracts: [{ outgoingState: { product: { position: '桌面中间偏左' }, characters: [{ characterId: 'person', wardrobe: '白衬衫', heldProps: ['杯子'] }] },
      incomingState: { product: { position: '桌面中间偏左' }, lighting: '左窗柔和自然光' } }, {}] };
}
const parseBody = (prompt: string) => JSON.parse(prompt.slice(prompt.indexOf('{'), prompt.lastIndexOf('}') + 1));

test('submission audit reads anchored and legacy prompt bodies without changing the submitted prompt', () => {
  const plan = validateOriginalPlan(raw(), brief, '', [], 9);
  const shot = plan.shots[0];
  shot.productionContext!.creativeBible.globalVisualAnchor += '\nAnchor includes {braces} and \"quotes\"';
  shot.productionContext!.creativeBible.environments[0].layout += '\nLayout includes {braces}';
  const audio = nativeAudioDirection(compileSavedStoryboard(plan), { voiceover: true }, COMPILED_ORIGINAL_EXECUTION_POLICY);
  for (const direction of [undefined, audio]) {
    const prompt = originalShotPrompt(shot, brief, false, direction);
    assert.throws(() => JSON.parse(prompt), SyntaxError, 'reproduce the obsolete submission audit parser');
    const parsed = originalShotPromptBody(prompt);
    assert.deepEqual(parsed, parseBody(prompt.slice(prompt.indexOf('\n{') + 1)));
    assert.ok(parsed.sharedEnvironment);
    assert.ok(prompt.endsWith(productionVideoSuffix));
  }
  const legacy = originalShotPrompt({ ...shot, productionContext: undefined }, brief, false);
  assert.deepEqual(originalShotPromptBody(legacy), JSON.parse(legacy));
  for (const malformed of ['not-json', 'null', '[]', '[全局视觉锚点] secret invalid']) {
    assert.throws(() => originalShotPromptBody(malformed), error => {
      assert.equal((error as any).code, 'VIDEO_SHOT_PROMPT_INVALID');
      assert.ok(!(error as Error).message.includes('secret'));
      return true;
    });
  }
});

test('LLM schema starts with bible and timeline and contains all mandatory directions', () => {
  const prompt = originalPrompt('storyboard', input.parameters), data = JSON.parse(prompt.userPrompt);
  assert.deepEqual(Object.keys(data.requiredOutput).slice(0, 2), ['creativeBible', 'storyTimeline']);
  for (const rule of ['必须定义全局视觉锚点', '默认采用高动态、快节奏、多动作衔接', '禁止超过3秒的静止或缓慢平移', 'ceil(总秒数/3)', '用户明确指定的风格优先']) assert.ok(prompt.systemPrompt.includes(rule),rule);
  assert.ok(data.requiredOutput.continuityContracts);
  assert.ok(data.requiredOutput.creativeBible.environments[0].layout);
});

test('bible is authoritative, contexts survive save compilation and JSON round trip', () => {
  const plan = validateOriginalPlan(raw(), brief, '', [], 9);
  assert.equal(plan.globalVisualAnchor, raw().creativeBible.globalVisualAnchor);
  assert.ok(plan.shots.every(s => s.productionContext?.environmentId === 'desk'));
  const saved = validateOriginalPlan(compileSavedStoryboard(JSON.parse(JSON.stringify(plan))), brief, '', [], 9);
  assert.deepEqual(saved, plan);
  assert.equal(saved.creativeBible?.product.briefSnapshot.prohibitedClaims, brief.prohibitedClaims);
});

test('native and silent prompts actually begin with bible anchor/layout and end with required suffix', () => {
  const plan = validateOriginalPlan(raw(), brief);
  for (const audio of [undefined, nativeAudioDirection(plan), nativeAudioDirection(plan, undefined, COMPILED_ORIGINAL_EXECUTION_POLICY)]) {
    for (const shot of plan.shots) {
      const prompt = originalShotPrompt(shot, brief, false, audio);
      assert.ok(prompt.startsWith('[全局视觉锚点] ' + plan.creativeBible!.globalVisualAnchor + '\n[环境布局] ' + plan.creativeBible!.environments[0].layout + '\n'));
      assert.ok(prompt.endsWith(productionVideoSuffix));
      const body = parseBody(prompt);
      assert.equal(body.productionBeats[0].action, shot.visual);
      assert.equal(body.productionBeats[0].startSeconds, 0);
      assert.equal(body.sharedCharacters[0].wardrobe, '白衬衫');
      if (audio) assert.equal(body.audio.spokenScript, shot.voiceover);
    }
  }
});

test('missing contracts, malformed optional fields and partial nested states never block', () => {
  for (const value of [undefined, null, [], {}, [null], [{ outgoingState: null, incomingState: { product: null }, edit: 3, review: [] }]]) {
    const source = raw(); source.continuityContracts = value;
    const plan = validateOriginalPlan(source, brief);
    assert.equal(plan.continuityContracts?.length, 2);
    const [a, b] = plan.continuityContracts!;
    assert.equal(a.outgoingState.product.appearance, brief.appearance);
    assert.equal(a.incomingState.characters[0].wardrobe, '白衬衫');
    assert.equal(a.fromClip.id, 'clip-1'); assert.equal(b.fromClip.id, 'clip-2');
    assert.equal(a.boundaryTimeSeconds, 3); assert.equal(b.boundaryTimeSeconds, 6);
    assert.equal(b.incomingState.lighting, a.incomingState.lighting);
  }
});

test('one generation clip can execute several local beats without another model request per beat', () => {
  const source = raw(); source.shots = [{ ...source.shots[0], durationSeconds: 9 }];
  const plan = validateOriginalPlan(source, brief), context = plan.shots[0].productionContext!;
  assert.equal(plan.shots.length, 1); assert.equal(context.beats.length, 3);
  assert.deepEqual(context.beats.map(beat => [beat.startSeconds, beat.endSeconds]), [[0, 3], [3, 6], [6, 9]]);
  assert.deepEqual(plan.continuityContracts, []);
  assert.equal(parseBody(originalShotPrompt(plan.shots[0], brief, false)).productionBeats.length, 3);
});

test('sub-millisecond JSON clock drift is normalized before deriving continuity boundaries', () => {
  const source = raw();
  source.storyTimeline.beats[1].range.endSeconds = 5.9998;
  source.storyTimeline.beats[2].range.startSeconds = 6.0002;
  const plan = validateOriginalPlan(source, brief);
  assert.equal(plan.storyTimeline!.beats[2].range.startSeconds, 5.9998);
  assert.equal(plan.continuityContracts![1].boundaryTimeSeconds, 6);
});

test('every optional contract field may be absent without invalidating the plan', () => {
  const baseline = validateOriginalPlan(raw(), brief);
  for (const key of Object.keys(baseline.continuityContracts![0])) {
    const source = JSON.parse(JSON.stringify(baseline)); delete source.continuityContracts[0][key];
    assert.doesNotThrow(() => validateOriginalPlan(source, brief), key);
  }
});

test('nested omissions inherit preceding state without copying identifiers, times or action phase', () => {
  const plan = validateOriginalPlan(raw(), brief), [a, b] = plan.continuityContracts!;
  assert.equal(b.outgoingState.product.position, a.incomingState.product.position);
  assert.equal(b.outgoingState.lighting, '左窗柔和自然光');
  assert.equal(b.incomingState.actionPhase, raw().storyTimeline.beats[2].openingState);
  assert.notEqual(a.id, b.id);
});

test('scene and character changes use current bible defaults, not stale prior identities', () => {
  const source = raw(); source.creativeBible.environments.push({ id: 'shelf', layout: '商品置于白色架子', lightSources: [{ position: '右侧', direction: '右向左' }] });
  source.storyTimeline.beats[2].environmentId = 'shelf'; source.storyTimeline.beats[2].characterIds = [];
  const plan = validateOriginalPlan(source, brief), boundary = plan.continuityContracts![1];
  assert.equal(boundary.relationship, 'scene-change');
  assert.equal(boundary.incomingState.environmentId, 'shelf');
  assert.equal(boundary.incomingState.characters.length, 0);
  assert.equal(boundary.incomingState.lighting, '右侧 右向左');
  assert.equal(plan.shots[2].productionContext!.creativeBible.characters.length, 0);
});

test('facts, timeline coverage, missing core scene and impossible references remain blocking', () => {
  for (const mutate of [
    (v: any) => { v.storyTimeline.beats[0].factIds = [99]; },
    (v: any) => { v.storyTimeline.beats[1].range.startSeconds = 4; },
    (v: any) => { v.storyTimeline.beats[2].range.endSeconds = 8; },
    (v: any) => { v.storyTimeline.sellingPointCoverage = []; },
    (v: any) => { v.creativeBible.environments[0].layout = ''; },
    (v: any) => { v.storyTimeline.beats[0].environmentId = 'unknown'; },
  ]) { const source = raw(); mutate(source); assert.throws(() => validateOriginalPlan(source, brief), { code: 'ORIGINAL_PLAN_INVALID' }); }
});

test('long static and slow beats preserve creative intent through compilation and video prompts', () => {
  for (const [action, movement, speed] of [['静止展示杯子', 'static', 'static'], ['缓慢转动杯子，微微抬起，慢动作展示', 'push-in', 'slow']]) {
    const source = raw();
    source.shots = [{ ...source.shots[0], durationSeconds: 9 }];
    source.storyTimeline.beats = [{ ...source.storyTimeline.beats[0], action, range: { startSeconds: 0, endSeconds: 9 }, camera: { framing: 'medium', movement, speed, target: '杯子' } }];
    source.storyTimeline.sellingPointCoverage[0].beatIds = ['beat-1'];
    source.continuityContracts = [];
    const plan = validateOriginalPlan(source, brief, '', [], 9);
    assert.equal(plan.storyTimeline!.beats[0].action, action);
    assert.equal(plan.storyTimeline!.beats[0].camera.speed, speed);
    assert.deepEqual(plan.storyTimeline!.pacing.targetChangeIntervalSeconds, { min: 9, max: 9 });
    const saved = validateOriginalPlan(compileSavedStoryboard(JSON.parse(JSON.stringify(plan))), brief, '', [], 9);
    const prompt = originalShotPrompt(saved.shots[0], brief, false);
    assert.ok(prompt.includes(action));
    assert.doesNotMatch(prompt, /不要慢动作|动作迅速连贯|画面为手机实拍感/);
  }
});

test('new generation retries missing core documents and persists validated production output', async () => {
  let calls = 0;
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, async generate(request) {
    calls++;
    if (calls === 2) assert.match(JSON.parse(String(request.parameters.userPrompt)).validationFeedback, /creativeBible和storyTimeline/);
    const value = raw(); if (calls === 1) { delete value.creativeBible; delete value.storyTimeline; }
    return { status: 'succeeded', outputReferences: { structured: value } };
  } };
  const result = await generateOriginalPlans(provider, input, 1);
  assert.equal(calls, 2);
  const output = result.outputReferences!.structured as any;
  assert.equal(output.creativeBible.id, 'bible');
  assert.ok(output.shots[0].productionContext);
  assert.equal(output.continuityContracts.length, 2);
});

test('new generation rejects permanently missing documents but old saved storyboards remain readable', async () => {
  const legacy = raw(); delete legacy.creativeBible; delete legacy.storyTimeline;
  assert.doesNotThrow(() => validateOriginalPlan(legacy, brief));
  assert.throws(() => requireOriginalProduction(legacy), { code: 'ORIGINAL_PLAN_INVALID' });
  let calls = 0;
  const provider: AiProvider = { name: 'fixture', capabilities: { taskTypes: ['storyboard'] }, async generate() { calls++; return { status: 'succeeded', outputReferences: { structured: legacy } }; } };
  await assert.rejects(() => generateOriginalPlans(provider, input, 1), { code: 'ORIGINAL_PLAN_INVALID' });
  assert.equal(calls, 3);
});

test('real HTTP video request forwards the prefix, layout, current actions and suffix unchanged', async () => {
  const plan = validateOriginalPlan(raw(), brief), sent: string[] = [], mp4 = Buffer.alloc(128); mp4.write('ftyp', 4);
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const form = await new Request('http://fixture', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
      sent.push(String(form.get('prompt')));
      res.end(JSON.stringify({ id: 'clip-' + sent.length, status: 'completed', seconds: 3 }));
    } else { req.resume(); res.end(mp4); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    for (const shot of plan.shots) {
      const prompt = originalShotPrompt(shot, brief, false);
      await generateOriginalClip({ config: { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
        apiKey: 'fixture', model: 'gateway/custom-video', size: '720x1280', durationSeconds: 9 },
        seconds: 3, prompt, reference: Buffer.from('fixture'), onSubmitted: async () => undefined });
      // Multipart string fields normalize line endings to CRLF on the wire.
      assert.equal(sent.at(-1)!.replace(/\r\n/g, '\n'), prompt);
    }
    assert.equal(sent.length, 3);
    assert.ok(sent.every(prompt => prompt.startsWith('[全局视觉锚点] ') && prompt.includes('[环境布局] ') && prompt.endsWith(productionVideoSuffix)));
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
