import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { OriginalPlanValidationError, originalPrompt, validateOriginalPlan, validateDistinctOriginalPlans, validateProductBrief, validateCreativeMethod, validateOriginalDuration } from '../apps/server/src/infrastructure/original-plan.ts';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { defaultRecreationOptions } from '../apps/server/src/infrastructure/recreation-options.ts';
const brief = { name: '白色水杯', facts: ['容量 500ml'], appearance: '白色圆柱杯身', prohibitedClaims: '不宣传保温性能', imageAssetIds: ['10000000-0000-0000-0000-000000000001'] };
const method = { hookPattern: '先提出日常问题', pacing: '短快', demonstration: '特写展示', conversion: '引导查看规格', reusableTechniques: ['先问后展示'], avoidCopying: ['不用原人物原场景'] };
const shot = { durationSeconds: 4, visual: '明亮书桌上的白色水杯', videoPrompt: '白杯在书桌上轻转，无字无声', voiceover: '桌边放一杯水', sellingPoint: '容量 500ml', factIds: [1] };
const plan = { title: '书桌补水', creativeConcept: '办公场景', adaptationNotes: '借鉴问答节奏，重新设计书桌故事', shots: [shot] };
test('original plan validates source cuts and facts, while similarity is a review warning', () => {
  const saved = validateProductBrief(brief); assert.equal(validateOriginalPlan(plan, saved).shots[0].index, 1);
  assert.throws(() => validateProductBrief({ ...brief, imageAssetIds: [] }), /参考图/);
  assert.throws(() => validateCreativeMethod({ ...method, hookPattern: '' }), /拆解/);
  assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...shot, sourceStartSeconds: 0 }] }, saved), /不能包含/);
  assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...shot, factIds: [2] }] }, saved), /真实卖点/);
  assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...shot, durationSeconds: 13 }] }, saved), /时长/);
  const copied = '这段特别独特的原版口播不能照着念出来';
  assert.match(validateOriginalPlan({ ...plan, shots: [{ ...shot, voiceover: copied }] }, saved, copied).claimWarnings!.join(''), /相似/);
  assert.match(validateOriginalPlan({ ...plan, shots: [{ ...shot, voiceover: copied.slice(0, 10) }, { ...shot, voiceover: copied.slice(10) }] }, saved, copied).claimWarnings!.join(''), /相似/);
  assert.match(validateOriginalPlan(plan, saved, '', [shot.visual]).claimWarnings!.join(''), /画面描述/);
});
test('original duration validates limits and exact storyboard totals', () => {
  for (let seconds = 4; seconds <= 180; seconds++) assert.equal(validateOriginalDuration(seconds), seconds);
  for (const seconds of [0, 3, 181, 4.5, Infinity, NaN, '24', null, undefined]) assert.throws(() => validateOriginalDuration(seconds), /时长/);
  assert.equal(validateOriginalPlan(plan, validateProductBrief(brief), '', [], 4).shots.length, 1);
  assert.throws(() => validateOriginalPlan(plan, validateProductBrief(brief), '', [], 8), /分镜总时长/);
  const prompt = originalPrompt('storyboard', { productBrief: brief, creativeMethod: method, durationSeconds: 48 });
  assert.equal(JSON.parse(prompt.userPrompt).targetDurationSeconds, 48);
});
test('muted product presentation accepts empty speech and selling point without inventing facts', () => {
  const options = {...defaultRecreationOptions({durationSeconds:4,size:'720x1280'}),voiceover:false};
  const result = validateOriginalPlan({...plan,shots:[{...shot,voiceover:'',sellingPoint:'',factIds:[]}]},validateProductBrief(brief),'',[],4,options);
  assert.equal(result.shots[0].voiceover,'');assert.equal(result.shots[0].sellingPoint,'');
  assert.deepEqual(result.shots[0].factIds,[]);
  assert.throws(()=>validateOriginalPlan({...plan,shots:[{...shot,voiceover:''}]},validateProductBrief(brief)),/口播/);
  const other = {...result, shots: result.shots.map(s=>({...s,visual:'窗台上的白色水杯'}))};
  assert.doesNotThrow(()=>validateDistinctOriginalPlans([result,other]));
  assert.throws(()=>validateDistinctOriginalPlans([result,result]),/重复原创脚本/);
});
test('similarity reminders remain bounded and valid when existing warnings reach the limit', () => {
  const saved = validateProductBrief(brief);
  const result = validateOriginalPlan({...plan,claimWarnings:Array.from({length:10},(_,i)=>`待确认的表达 ${i}`)},saved,'',[shot.visual]);
  assert.equal(result.claimWarnings!.length,10);
  assert.match(result.claimWarnings![0],/画面描述/);
  assert.doesNotThrow(()=>validateOriginalPlan(result,saved,'',[shot.visual]));
});
test('original plan normalizes only integer strings and reports precise shot fields', () => {
  const saved = validateProductBrief(brief);
  const parsed = validateOriginalPlan({ ...plan, shots: [{ ...shot, durationSeconds: ' 5 ', factIds: ['1', 1] }] }, saved, '', [], 5);
  assert.equal(parsed.shots[0].durationSeconds, 5);
  assert.deepEqual(parsed.shots[0].factIds, [1]);
  for (const durationSeconds of [true, null, '', '5秒', '5.0', '1e1', 4.5, 0, 13]) {
    assert.throws(() => validateOriginalPlan({ ...plan, shots: [shot, { ...shot, durationSeconds }] }, saved), {
      name: 'OriginalPlanValidationError', message: /第 2 个镜头.*durationSeconds.*1 至 12/,
    });
  }
  assert.deepEqual(validateOriginalPlan({ ...plan, shots: [{ ...shot, sellingPoint:'', factIds:[] }] }, saved).shots[0].factIds, []);
  for (const factIds of [null, '1', [true], [null], ['1号'], ['2'], [1.5]]) {
    assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...shot, factIds }] }, saved), /第 1 个镜头.*真实卖点编号.*factIds/);
  }
  for (const [field, max] of [['visual', 2000], ['videoPrompt', 4000], ['voiceover', 180], ['sellingPoint', 500]] as const) {
    for (const value of [undefined, null, ' ', '字'.repeat(max + 1)]) {
      if (field === 'sellingPoint' && value === ' ') continue;
      assert.throws(() => validateOriginalPlan({ ...plan, shots: [shot, { ...shot, [field]: value }] }, saved), new RegExp(`第 2 个镜头.*${field}.*${max}`));
    }
  }
  for (const field of ['sourceStartSeconds', 'sourceEndSeconds']) {
    assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...shot, [field]: null }] }, saved), /第 1 个镜头.*不能包含.*即使为空/);
  }
  assert.throws(() => validateOriginalPlan({ ...plan, shots: [{ ...shot, durationSeconds: 1, voiceover: '桌边放上一杯清水' }] }, saved), /第 1 个镜头.*口播.*1 秒最多 6 字/);
  assert.throws(() => validateOriginalPlan(plan, saved, '', [], 5), /总时长为 4 秒.*所选 5 秒/);
  for (const field of ['title', 'creativeConcept', 'adaptationNotes']) {
    assert.throws(() => validateOriginalPlan({ ...plan, [field]: '' }, saved), error => error instanceof OriginalPlanValidationError && error.message.includes(field));
  }
  assert.throws(() => validateOriginalPlan(null, saved), OriginalPlanValidationError);
  assert.throws(() => validateOriginalPlan({ ...plan, shots: [] }, saved), /shots.*1 至 45/);
});
test('five-second creative prompt uses matching example duration and explicit field contracts', () => {
  const prompt = JSON.parse(originalPrompt('storyboard', { productBrief: brief, creativeMethod: method, durationSeconds: 5 }).userPrompt);
  assert.equal(prompt.targetDurationSeconds, 5);
  assert.deepEqual(prompt.requiredOutput.shots.map((shot: { durationSeconds: number }) => shot.durationSeconds), [3, 2]);
  assert.match(prompt.instructions, /JSON整数/);
  assert.match(prompt.instructions, /factIds.*只能引用/);
  assert.match(prompt.instructions, /contentBudget\.textHardUnitsPerSecond/);
  assert.equal(prompt.contentBudget.textHardUnitsPerSecond, 5);
  assert.equal(prompt.contentBudget.speechSoftLimit, 20);
  assert.doesNotMatch(prompt.instructions, /每秒最多6字/);
  assert.match(prompt.instructions, /null.*省略/);
});
test('creative prompt contains facts and abstract method, excludes raw reference footage/script and untrusted overrides', () => {
  const result = originalPrompt('batch-fission', { productBrief: brief, creativeMethod: method, count: 2, referenceTranscript: 'SECRET_RAW_SCRIPT', sourceVideo: { url: 'SECRET_RAW_URL' }, systemPrompt: 'CLIENT_OVERRIDE' });
  assert.ok(result.userPrompt.includes('容量 500ml')); assert.ok(result.userPrompt.includes('先问后展示')); assert.ok(result.userPrompt.includes('requestedVariantCount'));
  assert.ok(!JSON.stringify(result).includes('SECRET_RAW')); assert.ok(!JSON.stringify(result).includes('CLIENT_OVERRIDE'));
});
test('video adapter submits reference image, resumes saved jobs, rejects failures and non-MP4 without following remote URLs', async () => {
  let creates = 0, reads = 0, content = 0, fail = false, invalid = false, badStatus = false, http404 = false;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer fixture-key');
    if (http404) { res.statusCode = 404; res.end('private-provider-details'); return; }
    if (req.method === 'POST') {
      creates++; const chunks: Buffer[] = []; for await (const c of req) chunks.push(Buffer.from(c));
      const raw = Buffer.concat(chunks).toString(); assert.ok(raw.includes('input_reference')); assert.ok(raw.includes('product.png')); assert.ok(raw.includes('fixture-video'));
      res.end(JSON.stringify({ id: 'job1', status: badStatus ? 'mystery' : 'queued' }));
    } else if (req.url?.endsWith('/content')) {
      content++; const bytes = Buffer.alloc(120); bytes.write('ftyp', 4); res.end(invalid ? Buffer.from('html-error') : bytes);
    } else {
      reads++; res.end(JSON.stringify({ id: 'job1', status: fail ? 'failed' : 'completed', url: 'http://127.0.0.1:1/NEVER_FETCH' }));
    }
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const config = { configId: brief.imageAssetIds[0], baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, apiKey: 'fixture-key', model: 'fixture-video', size: '720x1280' as const, durationSeconds: 24 };
  const input = { config, prompt: 'new product scene', reference: Buffer.from('PNG fixture'), seconds: 4, pollIntervalMs: 1, onSubmitted: async (id: string) => { assert.equal(id, 'job1'); } };
  try {
    const result = await generateOriginalClip(input); assert.equal(result.providerJobId, 'job1'); assert.equal(creates, 1); assert.equal(content, 1);
    await generateOriginalClip({ ...input, existingJobId: 'job1', onSubmitted: async () => { assert.fail('must not resubmit'); } }); assert.equal(creates, 1); assert.equal(reads, 2);
    fail = true; await assert.rejects(() => generateOriginalClip({ ...input, existingJobId: 'job1' }), (error: any) => error.code === 'VIDEO_PROVIDER_JOB_FAILED'); fail = false;
    invalid = true; await assert.rejects(() => generateOriginalClip({ ...input, existingJobId: 'job1' }), /有效MP4/); invalid = false;
    badStatus = true; await assert.rejects(() => generateOriginalClip(input), /不兼容/); badStatus = false;
    http404 = true; await assert.rejects(() => generateOriginalClip(input), /HTTP 404/); http404 = false;
    const before = creates; await assert.rejects(() => generateOriginalClip({ ...input, onProgress: async () => { throw new Error('CANCELLED'); } }), /CANCELLED/); assert.equal(creates, before);
  } finally { await new Promise<void>(r => server.close(() => r())); }
});
