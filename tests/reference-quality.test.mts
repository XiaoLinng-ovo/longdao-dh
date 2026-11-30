import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterFissionReferenceAudio, validateReferenceEvidence, visualOnlyReference } from '../apps/server/src/modules/fission-reference.ts';
import { assessReferenceQuality, requireReferenceQuality } from '../apps/server/src/infrastructure/reference-quality.ts';
import { referenceCreativeContext } from '../apps/server/src/infrastructure/reference-context.ts';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';
import { proofreadTranscript } from '../apps/server/src/skills/transcript-proofread/index.ts';

const method = { hookPattern: 'Question', pacing: 'Fast', demonstration: 'Details', conversion: 'View', reusableTechniques: ['Close ups'], avoidCopying: ['Room'] };
const transcript = { text: '现在清货 这件上衣', segments: [{ start: 0, end: 2, text: '现在清货' }, { start: 2, end: 5, text: '这件上衣' }] };
const base = () => ({ analysisBasis: 'video-frames', audioAnalyzed: true, videoId: 'video', inputAssetId: 'asset', durationSeconds: 5,
  frames: [{ assetId: 'frame', timeSeconds: 1 }], transcript: structuredClone(transcript), asrTranscript: structuredClone(transcript) });
function evidence(issues: unknown[] = []) {
  const filtered = filterFissionReferenceAudio({ ...base(), transcriptProofread: { status: 'completed', issues } });
  const checked = validateReferenceEvidence({ analysisEvidence: filtered, aiStructuredOutput: { scene: 'SCENE_SENTINEL', creativeMethod: method,
    logicSteps: [{ title: 'LOGIC_SENTINEL', description: '先展示再说明' }],
    shots: [{ visual: 'VISUAL_SENTINEL', camera: 'CAMERA_SENTINEL', sourceStartSeconds: 0, sourceEndSeconds: 5 }] } });
  return { ...checked.evidence, shotMatches: checked.output.shots };
}

test('unverified source claims retain original words and timing without becoming product facts', () => {
  const input = { ...base(), transcriptProofread: { status: 'completed', issues: [{ index: 0, kind: 'claim-unverified', message: '促销未核实' }] } };
  const before = structuredClone(input);
  const result: any = filterFissionReferenceAudio(input);
  assert.deepEqual(result.transcript, transcript);
  assert.deepEqual(input, before);
  assert.equal(result.sourceClaims[0].status, 'unverified');
  assert.equal(result.sourceClaims[0].text, '现在清货');
  assert.equal(result.sourceClaims[0].start, 0);
  assert.equal(result.referenceCoverage.omittedSegments, 0);
  assert.equal(result.asrTranscript, undefined);
  assert.equal(assessReferenceQuality(evidence(input.transcriptProofread.issues)).status, 'passed');
});

test('recognition doubts remain excluded without blocking product-led generation', () => {
  for (const kind of ['recognition', undefined, 'unknown']) {
    const value = evidence([{ index: 0, kind, message: '原音不明' }, { index: 0, kind: 'claim-unverified', message: '宣传待核实' }]);
    assert.equal((value.transcript as any).text, '这件上衣');
    assert.deepEqual(value.sourceClaims, []);
    assert.equal(assessReferenceQuality(value).status, 'warning');
    assert.doesNotThrow(() => requireReferenceQuality(value, 1));
    assert.equal(assessReferenceQuality(value).generationAllowed, true);
    assert.doesNotThrow(() => requireReferenceQuality(value, undefined));
  }
});

test('failed audio cannot pass as silent footage; confirmed missing audio track can', () => {
  const value = evidence();
  for (const code of ['SPEECH_TIMEOUT', 'SPEECH_NO_SPEECH', 'SPEECH_NOT_CONFIGURED']) {
    assert.equal(assessReferenceQuality(visualOnlyReference(value, code)).status, 'warning');
  }
  const { transcript: _t, asrTranscript: _a, ...silent } = base();
  const valueSilent = { ...value, ...filterFissionReferenceAudio({ ...silent, noSpeech: true, noSpeechReason: 'no-audio-track' }) };
  assert.equal(assessReferenceQuality(valueSilent).status, 'passed');
  assert.equal(assessReferenceQuality({ ...valueSilent, noSpeechReason: 'empty-asr' }).status, 'warning');
  assert.equal(assessReferenceQuality({ ...valueSilent, audioAnalyzed: false }).status, 'warning');
});

test('complete historical proofreading can pass a new preflight without rewriting its stored evidence', () => {
  const { referenceCoverage: _coverage, ...value } = evidence();
  const legacy = { ...value, asrTranscript: structuredClone(transcript), transcriptProofread: { status: 'completed', issues: [] } };
  const before = structuredClone(legacy);
  assert.equal(assessReferenceQuality(legacy).status, 'passed');
  assert.deepEqual(legacy, before);
  assert.equal(assessReferenceQuality({ ...legacy, transcriptProofread: { status: 'partial', issues: [] } }).status, 'warning');
  assert.equal(assessReferenceQuality({ ...legacy, transcriptProofread: { status: 'completed', issues: [{ index: 0 }] } }).status, 'warning');
});
test('only full source-bound native digital silence may bypass the speech quality gate',()=>{
  const sha='a'.repeat(64),survey={version:1,method:'native-all-channel-peak',sourceSha256:sha,durationSeconds:5,sampleRate:48000,channels:2,blocks:[{start:0,end:5,silent:true}]};
  const value={...evidence(),hasAudioTrack:true,audioSourceSha256:sha,audioSilenceEvidence:survey,noSpeech:true,noSpeechReason:'verified-digital-silence',transcript:undefined};
  assert.equal(assessReferenceQuality(value).status,'passed');
  for(const patch of [{audioSourceSha256:'b'.repeat(64)},{audioSilenceEvidence:{...survey,blocks:[{start:0,end:5,silent:false}]}},{audioSilenceEvidence:{...survey,blocks:[{start:0,end:4,silent:true}]}},{hasAudioTrack:false}])assert.equal(assessReferenceQuality({...value,...patch}).status,'warning');
});

test('missing understanding, invalid reference duration and partial timelines are advisory', () => {
  const value = evidence();
  assert.equal(assessReferenceQuality(value).status, 'passed');
  for (const patch of [{ frames: [] }, { durationSeconds: 601 }, { durationSeconds: NaN },
    { referenceAnalysis: { status: 'partial', basis: 'reference' } }, { shotMatches: [] },
    { shotMatches: [{ visual: 'head only', sourceStartSeconds: 0, sourceEndSeconds: 2 }] },
    { shotMatches: [{ visual: 'tail only', sourceStartSeconds: 2, sourceEndSeconds: 5 }] },
    { shotMatches: [{ visual: 'out of bounds', sourceStartSeconds: 0, sourceEndSeconds: 6 }] }]) {
    assert.equal(assessReferenceQuality({ ...value, ...patch }).status, 'warning');
  }
  assert.equal(assessReferenceQuality({ ...value, durationSeconds: 600, shotMatches: [{ visual: 'full', sourceStartSeconds: 0, sourceEndSeconds: 600 }] }).status, 'passed');
  assert.throws(() => requireReferenceQuality(value, 2), { code: 'REFERENCE_QUALITY_POLICY_UNSUPPORTED' });
});

test('creative prompt carries transcript, narrative and camera but excludes raw frames and secrets', () => {
  const value = { ...evidence([{ index: 0, kind: 'claim-unverified', message: '促销未核实' }]), apiKey: 'SECRET_SENTINEL',
    frames: [{ dataUrl: 'DATA_URL_SENTINEL' }], rawResponse: 'RAW_SENTINEL' };
  const prompt = originalPrompt('storyboard', { productBrief: { name: '上衣', facts: ['纯棉'], appearance: '白色', prohibitedClaims: '', imageAssetIds: [] },
    creativeMethod: method, sourceEvidence: value, durationSeconds: 5 });
  const user = JSON.parse(prompt.userPrompt);
  assert.equal(user.referenceContext.transcript.text, transcript.text);
  assert.equal(user.referenceContext.segments[1].end, 5);
  assert.equal(user.referenceContext.understanding.logicSteps[0].title, 'LOGIC_SENTINEL');
  assert.equal(user.referenceContext.shots[0].camera, 'CAMERA_SENTINEL');
  assert.equal(user.referenceContext.sourceClaims[0].status, 'unverified');
  assert.deepEqual(user.product.facts, [{ id: 1, fact: '纯棉' }]);
  for (const secret of ['SECRET_SENTINEL', 'DATA_URL_SENTINEL', 'RAW_SENTINEL']) assert.ok(!prompt.userPrompt.includes(secret));
  assert.equal(user.referenceContext.truncated, false);
  assert.match(user.referenceContext.availability.instruction, /不完整不妨碍新脚本生成/);
  assert.match(user.referenceContext.availability.instruction, /不补造/);
});

test('reference context is bounded and reports truncation explicitly', () => {
  const context = referenceCreativeContext({ transcript: { text: 'x'.repeat(1000000), segments: Array.from({ length: 600 }, () => ({ text: 'y'.repeat(4000) })) } });
  assert.ok(context?.truncated);
  assert.ok(JSON.stringify(context).length < 150000);
  assert.ok(assessReferenceQuality({ ...evidence(), transcript: { text: 'x'.repeat(1000000), segments: [] } }).issues.includes('REFERENCE_CONTEXT_TOO_LARGE'));
  assert.equal(referenceCreativeContext(null), null);
});

test('proofreader categorizes claims explicitly and defaults missing or invalid categories to recognition', async () => {
  const result = await proofreadTranscript({ workspaceId: 'w', taskId: 't', transcript }, { provider: { name: 'fixture', capabilities: { taskTypes: [] },
    generate: async request => {
      assert.match(String(request.parameters.systemPrompt), /claim-unverified/);
      return { status: 'succeeded', outputReferences: { structured: { corrections: [], issues: [
        { index: 0, kind: 'claim-unverified', message: '促销未核实' }, { index: 1, message: '不清楚' },
        { index: 1, kind: 'unsafe', message: '未知类别' },
      ] } } };
    } } });
  assert.deepEqual(result.report.issues.map(i => i.kind), ['claim-unverified', 'recognition', 'recognition']);
  assert.deepEqual(result.transcript.segments, transcript.segments);
});
