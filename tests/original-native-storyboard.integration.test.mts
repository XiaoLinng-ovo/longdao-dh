import assert from 'node:assert/strict';
import { randomUUID,createHash } from 'node:crypto';
import { mock, test } from 'node:test';
import sharp from 'sharp';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { factAuditVersion,requiredFissionFacts } from '../apps/server/src/infrastructure/fission-facts.ts';
import { ORIGINAL_EXECUTION_POLICY,LEGACY_ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import { recreationPolicy } from '../apps/server/src/infrastructure/recreation-policy.ts';
import { recreationOptions,recreationOptionsKey } from '../apps/server/src/infrastructure/recreation-options.ts';
import { loadFissionReference } from '../apps/server/src/modules/fission-reference.ts';
import { restoreGenerationInput } from '../apps/server/src/modules/generation-input-snapshot.ts';
import { billingTestDatabase } from './billing-test-database.mts';

for (const degradedReference of [false, true]) test('saved storyboard revisions are confirmed, snapshotted and retried with native audio and no TTS; degraded reference=' + degradedReference, {
  skip: !process.env.DATABASE_URL, timeout: 90000,
}, async () => {
  const dispose = await billingTestDatabase(), app = buildApp(); app.log.level = 'silent';
  const [org, workspace, user, asset, picture, video] = Array.from({ length: 6 }, () => randomUUID());
  const image = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const storageRead = mock.method(getObjectStorage(), 'readObject', async () => image);
  const originalFetch = globalThis.fetch, audits: any[] = [];
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://ai.longdaoec.com/v1/chat/completions', 'no video submission or live model access');
    const body = JSON.parse(String(init?.body)); audits.push(body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ approved: true, issues: [], warnings: [], contentReview: { requiredFit: true, actionFeasible: true, narrativeComplete: true, readable: true, planConsistent: true } }) } }] }), { headers: { 'content-type': 'application/json' } });
  };
  let token = '', batch: any;
  const call = async (method: any, url: string, payload?: unknown, status = 200, code?: string) => {
    const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, status, response.body);
    const body = response.json(); if (code) assert.equal(body.error?.code, code, response.body); return body.data;
  };
  try {
    await withTransaction(async c => {
      await c.query("INSERT INTO organizations(id,name) VALUES($1,'Native storyboard fixture')", [org]);
      await c.query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Native workspace')", [workspace, org]);
      await c.query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Native editor')", [user, user + '@test.invalid']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')", [user, workspace]);
      await c.query('INSERT INTO user_access_policies(user_id,can_generate_video) VALUES($1,true)', [user]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')", [org, user]);
      for (const [id, key, type, mime] of [[asset, 'ref.mp4', 'video', 'video/mp4'], [picture, 'cup.png', 'image', 'image/png']]) await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,$4,$5,100,'ready')", [id, workspace, key, type, mime]);
      await c.query("INSERT INTO video_materials(id,workspace_id,asset_id,title,duration_seconds) VALUES($1,$2,$3,'Native reference',5)", [video, workspace, asset]);
    });
    token = (await createSession(user, workspace)).token;
    for (const [capability, model] of [['storyboard', 'fixture-vision'], ['video_generation', 'seedance-2.0-mini']]) {
      const settings = await call('POST', '/api/v1/enterprise/ai/configs', { name: capability, model, apiKey: 'fixture-not-real', enabled: true });
      const config = settings.configs.find((c: any) => c.name === capability);
      await call('PUT', '/api/v1/enterprise/ai/bindings/' + capability, { configId: config.id, expectedRevision: 0, expectedConfigRevision: config.revision });
    }
    const settings = await call('GET', '/api/v1/enterprise/ai');
    await call('PUT', '/api/v1/enterprise/ai', { expectedRevision: settings.revision, enabled: true });
    assert.ok(!settings.capabilities.some((c: any) => /speech|tts/i.test(c.capability)), 'native video must not require a speech binding');
    await query("UPDATE memberships SET role='brand_operator' WHERE user_id=$1 AND workspace_id=$2", [user, workspace]);
    token = (await createSession(user, workspace)).token;
    const created = await call('POST', '/api/v1/recreation-sessions', {});
    const session = await call('PUT', '/api/v1/recreation-sessions/' + created.id, { ...created, name: '白色水杯', appearance: '白色杯身', facts: ['容量500ml'], imageAssetIds: [picture] });
    batch = await call('POST', '/api/v1/fission-batches', { sourceIds: [video], requestKey: randomUUID(), recreationSessionId: created.id });
    const path = '/api/v1/fission-batches/' + batch.id, item = () => batch.items[0];
    const plan = (stage: string) => call('POST', path + '/plan', { stage, itemIds: [item().id], requestKey: randomUUID() });
    const scriptQuote = await plan('create'), parameters = scriptQuote.specs.find((s: any) => s.stage === 'storyboard').body.parameters;
    const seed = async (stage: string, type: string, params: any, version: any) => {
      const id = randomUUID();
      const key = stage === 'transcript' ? scriptQuote.specs.find((spec: any) => spec.stage === 'transcript').body.idempotencyKey : randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,$4,'succeeded',$5,$6::jsonb,$7)", [id, workspace, video, type, key, JSON.stringify(params), user]);
      await query('INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision,dispatched) VALUES($1,$2,$3,$4,$5,0,$6,true)', [id, batch.id, item().id, workspace, stage, item().revision]);
      await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)', [workspace, id, JSON.stringify(version)]); return id;
    };
    const reference = await seed('transcript', 'frame-analysis', { workflowVersion: 2, renderMode: 'ai-original', sourceAssetId: asset, sourceVideo: { durationSeconds: 5 } }, {
      analysisEvidence: { analysisBasis: 'video-frames', audioAnalyzed: true, videoId: video, inputAssetId: asset, durationSeconds: 5, frames: [{ assetId: asset, timeSeconds: 0 }, { assetId: asset, timeSeconds: 4 }], referenceCoverage: { mode: 'visual-only', omittedSegments: 1 } },
      aiStructuredOutput: { scene: 'Cup details', creativeMethod: { hookPattern: 'Question', pacing: 'Fast', demonstration: 'Details', conversion: 'Specifications', reusableTechniques: ['Close ups'], avoidCopying: ['Original creator'] }, shots: [{ visual: 'Reference', sellingPoint: 'Example', sourceStartSeconds: 0, sourceEndSeconds: 5 }] },
    });
    if (degradedReference) {
      await query('DELETE FROM generation_versions WHERE task_id=$1', [reference]);
      await query("UPDATE generation_tasks SET status='failed',error_code='SHOT_MATCH_INVALID' WHERE id=$1", [reference]);
    }
    const transcriptRevision = (await loadFissionReference(workspace, reference)).revision;
    const output = { adaptation: { strategyVersion: 1, sourceDurationSeconds: 5, targetDurationSeconds: 5, coreObjective: '展示容量', selectedFactIds: [1], retainedMethods: ['demonstration'], omittedMethods: [{ method: 'hookPattern', reason: 'time-budget' }, { method: 'pacing', reason: 'optional-expression' }, { method: 'conversion', reason: 'time-budget' }], actionOutline: [{ shotIndex: 1, action: '展示杯身' }] }, title: '水杯', creativeConcept: '桌边展示', adaptationNotes: '独立演绎', performanceDirection: '自然亲切，重点词轻强调', musicSuggestion: '轻柔背景音乐', shots: [{ durationSeconds: 5, visual: '桌边白色杯身特写', videoPrompt: '旧的隐藏提示，禁止人物', voiceover: '这只水杯容量五百毫升。', subtitle: '容量展示', sellingPoint: '容量500ml', factIds: [1] }] };
    await seed('storyboard', 'storyboard', parameters, { ...parameters, analysisTaskId: reference, transcriptRevision, productBrief: { revision: session.revision }, sourceContext: { videoId: video }, aiStructuredOutput: output, factAuditVersion });
    batch = await call('GET', path); assert.ok(item().storyboardToken, item().readiness);
    assert.equal(parameters.videoGenerationModel, 'seedance-2.0-mini', 'legacy script plans must bind the actual video model');
    const incompatible = { ...structuredClone(output), shots: [
      { ...output.shots[0], durationSeconds: 3, voiceover: '先看杯身。', subtitle: '杯身' },
      { ...output.shots[0], durationSeconds: 2, voiceover: '看容量。', subtitle: '容量' },
    ] };
    batch = await call('PATCH', path + '/items/' + item().id, { revision: item().revision, draft: { storyboardOutput: incompatible } });
    assert.equal(item().storyboardToken, null); assert.match(item().readiness, /不支持 3 秒/);
    const blocked = await plan('generate'); assert.equal(blocked.specs.length, 0); assert.match(blocked.skipped[0].reason, /不支持 3 秒/);
    const repair = await plan('create');
    const repairSpec = repair.specs.find((spec: any) => spec.stage === 'storyboard');
    assert.ok(repairSpec, JSON.stringify(repair.skipped));
    assert.deepEqual(repairSpec.body.parameters.storyboardRepairSource.variants[0].shots.map((shot: any) => shot.durationSeconds), [3, 2]);
    assert.equal(audits.length, 0, 'invalid durations are blocked before model audit');
    batch = await call('PATCH', path + '/items/' + item().id, { revision: item().revision, draft: { storyboardOutput: output } });
    assert.ok(item().storyboardToken); assert.notEqual(item().storyboardToken, null);
    if (degradedReference) {
      assert.equal(item().tasks.find((task: any) => task.id === reference).status, 'degraded');
      const reusedPlan = await plan('create');
      assert.equal(reusedPlan.specs.length, 0, 'completed script does not trigger another reference call');
    }
    const initialToken = item().storyboardToken, initialRevision = item().revision;
    const edited = structuredClone(output); Object.assign(edited.shots[0], { visual: '模特拿起白色水杯展示杯身', voiceover: '五百毫升，日常随身带。', subtitle: '随身带' });
    batch = await call('PATCH', path + '/items/' + item().id, { revision: initialRevision, draft: { storyboardOutput: edited } });
    assert.equal(item().revision, initialRevision + 1); assert.equal(item().storyboardConfirmed, false);
    assert.equal(item().draft.storyboardOutput.shots[0].videoPrompt, edited.shots[0].visual);
    await call('PATCH', path + '/items/' + item().id, { revision: initialRevision, draft: { storyboardOutput: output } }, 409, 'FISSION_DRAFT_CONFLICT');
    await call('POST', path + '/confirm-storyboard', { itemId: item().id, token: initialToken }, 409, 'STORYBOARD_STALE');
    batch = await call('GET', path); const saved = structuredClone(item().draft.storyboardOutput);
    assert.equal(saved.shots[0].voiceover, edited.shots[0].voiceover); assert.equal(saved.shots[0].subtitle, '随身带');
    const confirmed = item().storyboardToken;
    batch = await call('POST', path + '/confirm-storyboard', { itemId: item().id, token: confirmed });
    assert.equal(item().storyboardConfirmed, true); assert.ok(Date.parse(item().draft.storyboardConfirmedAt));
    assert.equal(audits.length, 1); assert.match(JSON.stringify(audits), /模特拿起白色水杯/); assert.doesNotMatch(JSON.stringify(audits), /旧的隐藏提示/);
    const firstQuote = await plan('generate'); assert.equal(firstQuote.specs.length, 1, JSON.stringify(firstQuote.skipped));
    const snapshot = firstQuote.specs[0].body.parameters;
    assert.equal(snapshot.mediaTimingPolicyVersion, 3);
    assert.equal(snapshot.audioMode, 'model-native'); assert.equal(snapshot.executionPolicy, ORIGINAL_EXECUTION_POLICY);
    assert.deepEqual(snapshot.confirmedStoryboard, saved); assert.equal(snapshot.speechFingerprint, undefined);
    assert.equal(snapshot.storyboardProvenance.revision, initialRevision + 1); assert.equal(snapshot.storyboardProvenance.confirmation, confirmed);
    assert.match(snapshot.storyboardProvenance.outputHash, /^[a-f0-9]{64}$/);
    assert.equal(firstQuote.costBreakdown.speechBilling, 'model-native-no-tts');
    assert.deepEqual(snapshot.videoGenerationPlan.variants[0].clips.map((clip: any) => clip.requestedDurationSeconds), [5]);
    assert.equal(snapshot.videoGenerationPlan.totalRequestedSeconds, 5);
    await query("UPDATE enterprise_ai_configs SET model='sora-2' WHERE organization_id=$1 AND name='video_generation'", [org]);
    const changedModel = await call('GET', path);
    assert.equal(changedModel.items[0].storyboardToken, null); assert.match(changedModel.items[0].readiness, /不支持 5 秒/);
    await call('POST', path + '/commit', { operationId: firstQuote.operationId }, 409, 'BATCH_PLAN_CHANGED');
    await query("UPDATE enterprise_ai_configs SET model='seedance-2.0-mini' WHERE organization_id=$1 AND name='video_generation'", [org]);
    // A changed draft invalidates a priced plan before subscription confirmation.
    const newer = structuredClone(edited); newer.shots[0].voiceover = '日常随身带，五百毫升。';
    batch = await call('PATCH', path + '/items/' + item().id, { revision: item().revision, draft: { storyboardOutput: newer } });
    await call('POST', path + '/commit', { operationId: firstQuote.operationId }, 409, 'BATCH_PLAN_CHANGED');
    assert.equal((await query('SELECT count(*)::int n FROM billing_reservations'))!.rows[0].n, 0);
    assert.equal((await query('SELECT count(*)::int n FROM subscription_task_confirmations'))!.rows[0].n, 0);
    batch = await call('POST', path + '/confirm-storyboard', { itemId: item().id, token: item().storyboardToken });
    const finalToken = item().storyboardToken, finalOutput = structuredClone(item().draft.storyboardOutput), finalQuote = await plan('generate');
    assert.equal(finalQuote.specs.length, 1, JSON.stringify(finalQuote.skipped));
    batch = await call('POST', path + '/commit', { operationId: finalQuote.operationId });
    assert.equal(item().storyboardConfirmed, true); assert.equal(item().storyboardToken, finalToken, 'adding a native task cannot invalidate its own confirmation');
    const task = item().tasks.find((t: any) => t.stage === 'generate'); assert.ok(task);
    const committed = (await query('SELECT parameters,input_snapshot FROM generation_tasks WHERE id=$1', [task.id]))!.rows[0];
    const persisted = committed.parameters, inputSnapshot = committed.input_snapshot;
    assert.equal(inputSnapshot.version,1);assert.equal(inputSnapshot.brief.appearance,session.appearance);
    assert.equal(inputSnapshot.brief.revision,session.revision);assert.deepEqual(inputSnapshot.imageAssetIds,[picture]);
    assert.equal(inputSnapshot.source.assetId,asset);assert.equal(inputSnapshot.analysisTaskId,reference);
    assert.deepEqual(persisted.confirmedStoryboard, finalOutput); assert.equal(persisted.audioMode, 'model-native');
    await call('DELETE','/api/v1/assets/'+picture,undefined,409,'ASSET_IN_GENERATION');
    await call('POST','/api/v1/assets/'+picture+'/invalidate',undefined,409,'ASSET_IN_GENERATION');
    await call('DELETE','/api/v1/assets/'+asset,undefined,409,'ASSET_IN_GENERATION');
    await call('PATCH', path + '/items/' + item().id, { revision: item().revision, draft: { storyboardOutput: output } }, 409, 'FISSION_ITEM_LOCKED');
    await query("UPDATE generation_tasks SET status='failed',error_code='ORIGINAL_NATIVE_ADJUSTMENT_LIMIT',parameters=parameters-'mediaTimingPolicyVersion' WHERE id=$1", [task.id]);
    await query("UPDATE recreation_sessions SET appearance='Changed after submission',revision=$2 WHERE id=$1",[created.id,randomUUID()]);
    const restored = await restoreGenerationInput(workspace,inputSnapshot);
    assert.equal(restored.brief.appearance,session.appearance);assert.equal(restored.brief.revision,session.revision);
    assert.equal(restored.images[0].assetId,picture);assert.deepEqual(restored.images[0].bytes,image);
    const retry = await plan('retry'); assert.equal(retry.specs.length, 1, JSON.stringify(retry.skipped));
    assert.equal(retry.specs[0].retryTaskId, task.id); assert.equal(retry.specs[0].reuseReservation, true);
    assert.equal(retry.specs[0].body.parameters.mediaTimingPolicyVersion, 3);
    assert.equal((await query('SELECT parameters FROM generation_tasks WHERE id=$1',[task.id]))!.rows[0].parameters.mediaTimingPolicyVersion, undefined, 'planning does not upgrade the historical task before confirmation');
    assert.deepEqual(retry.specs[0].body.parameters.confirmedStoryboard, finalOutput);
    await call('POST', path + '/commit', { operationId: retry.operationId });
    assert.equal((await query('SELECT parameters FROM generation_tasks WHERE id=$1',[task.id]))!.rows[0].parameters.mediaTimingPolicyVersion, 3);
    assert.equal((await query('SELECT retry_count FROM generation_tasks WHERE id=$1', [task.id]))!.rows[0].retry_count, 1);
    assert.deepEqual((await query('SELECT input_snapshot FROM generation_tasks WHERE id=$1',[task.id]))!.rows[0].input_snapshot,inputSnapshot);
    assert.equal((await query('SELECT count(*)::int n FROM subscription_task_confirmations WHERE task_id=$1', [task.id]))!.rows[0].n, 1);
    assert.equal(audits.length, 2, 'retries never regenerate a storyboard or submit a video');
    await query('UPDATE recreation_sessions SET appearance=$2,revision=$3 WHERE id=$1',[created.id,session.appearance,session.revision]);
    // Reconstruct a pre-upgrade v1 confirmation; an upgrade must not invalidate its paid task.
    const version=(await query('SELECT id,parameters FROM generation_versions WHERE task_id=$1 AND origin<>$2 ORDER BY version DESC LIMIT 1',[persisted.storyboardTaskId,'manual-edit']))!.rows[0];
    const p=version.parameters,options=item().draft.recreationOptions===undefined?undefined:recreationOptions(item().draft.recreationOptions);
    function canonical(value:any):string{
      if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
      if(value&&typeof value==='object')return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
      return JSON.stringify(value)??'null';
    }
    const tokenFor=(policy:string,withPlan=true)=>createHash('sha256').update(canonical([persisted.storyboardTaskId,version.id,transcriptRevision,session.revision,1,finalOutput,...(withPlan?[persisted.videoGenerationPlan.sha256]:[]),policy,'model-native',
      requiredFissionFacts(item().draft.requiredFacts),factAuditVersion,p.adaptationPolicyVersion??null,typeof p.productImageFingerprint==='string'?p.productImageFingerprint:null,
      ...(p.recreationPolicy?[recreationPolicy(p.recreationPolicy,1)]:[]),...(options?[recreationOptionsKey(options),p.brandFingerprint??null]:[])])).digest('hex');
    assert.equal(tokenFor(ORIGINAL_EXECUTION_POLICY),finalToken,'fixture reproduces the confirmation token before changing policy');
    const legacyToken=tokenFor(LEGACY_ORIGINAL_EXECUTION_POLICY,false);
    const { videoGenerationPlan: _newPlan, ...legacyParameters } = persisted;
    await query("UPDATE generation_tasks SET status='failed',parameters=$2::jsonb WHERE id=$1",[task.id,JSON.stringify({...legacyParameters,executionPolicy:LEGACY_ORIGINAL_EXECUTION_POLICY,
      storyboardProvenance:{...persisted.storyboardProvenance,confirmation:legacyToken}})]);
    await query('UPDATE fission_batch_items SET storyboard_confirmation=$2 WHERE id=$1',[item().id,legacyToken]);
    batch=await call('GET',path);
    assert.equal(item().storyboardConfirmed,true);assert.equal(item().storyboardToken,legacyToken);
    const legacyRetry=await plan('retry');assert.equal(legacyRetry.specs.length,1,JSON.stringify(legacyRetry.skipped));
    assert.equal(legacyRetry.specs[0].retryTaskId,task.id);assert.equal(legacyRetry.specs[0].reuseReservation,true);
    assert.equal(legacyRetry.specs[0].body.parameters.executionPolicy,LEGACY_ORIGINAL_EXECUTION_POLICY);
    assert.deepEqual(legacyRetry.specs[0].body.parameters.confirmedStoryboard,finalOutput);
  } finally {
    globalThis.fetch = originalFetch; storageRead.mock.restore();
    try { await app.close(); } finally { await dispose(); }
  }
});

