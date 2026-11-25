import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('safe adaptation summary: read-only, private, source-bound and compatible with missing evidence', {
  skip: !process.env.DATABASE_URL, timeout: 60000,
}, async () => {
  const dispose = await billingTestDatabase();
  const app = buildApp(); app.log.level = 'silent';
  const org = randomUUID(), workspace = randomUUID(), owner = randomUUID(), other = randomUUID();
  const asset = randomUUID(), video = randomUUID(), task = randomUUID(), version = randomUUID();
  const secret = 'SECRET_REFERENCE_TRANSCRIPT_PROMPT_BRAND';
  let token = '';
  const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, expected = 200) => {
    const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, expected, response.body);
    return response.json().data;
  };
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Adaptation summary fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Summary fixture']);
    for (const user of [owner, other]) {
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', 'Summary operator']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, workspace]);
    }
    token = (await createSession(owner, workspace)).token;
    const session = await call('POST', '/api/v1/recreation-sessions', {});
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','summary.mp4','video','video/mp4',100,'ready')", [asset, workspace]);
    await query('INSERT INTO video_materials(id,workspace_id,asset_id,title) VALUES($1,$2,$3,$4)', [video, workspace, asset, 'Summary source']);
    let batch = await call('POST', '/api/v1/fission-batches', { sourceIds: [video], recreationSessionId: session.id, requestKey: randomUUID() });
    const path = '/api/v1/fission-batches/' + batch.id;
    const item = batch.items[0].id;
    assert.equal(batch.items[0].adaptationSummary, undefined);
    await query("INSERT INTO generation_tasks(id,workspace_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,'frame-analysis','succeeded',$4,$5::jsonb,$6)",
      [task, workspace, video, randomUUID(), JSON.stringify({ workflowVersion: 2, transcribeAudio: true }), owner]);
    await query("INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,revision,dispatched) VALUES($1,$2,$3,$4,'transcript',1,true)", [task, batch.id, item, workspace]);
    const parameters: any = {
      analysisEvidence: { analysisBasis: 'video-frames', audioAnalyzed: true, videoId: video, inputAssetId: asset, durationSeconds: 5,
        frames: [{ assetId: asset, timeSeconds: 0 }, { assetId: asset, timeSeconds: 4 }],
        referenceCoverage: { mode: 'partial-audio', omittedSegments: 2, description: secret },
        transcript: { text: secret, segments: [{ start: 0, end: 2, text: secret }] }, prompt: secret },
      aiStructuredOutput: { scene: secret, creativeMethod: { hookPattern: secret, pacing: secret, demonstration: secret,
        conversion: secret, reusableTechniques: [secret], avoidCopying: [secret] },
        shots: [{ visual: secret, sellingPoint: secret, sourceStartSeconds: 0, sourceEndSeconds: 5 }] },
    };
    const saveEvidence = () => query('UPDATE generation_versions SET parameters=$2::jsonb WHERE id=$1', [version, JSON.stringify(parameters)]);
    await query('INSERT INTO generation_versions(id,workspace_id,task_id,version,parameters) VALUES($1,$2,$3,1,$4::jsonb)', [version, workspace, task, JSON.stringify(parameters)]);
    for (const mode of ['partial-audio', 'audio-visual', 'visual-only', 'no-audio']) {
      delete parameters.analysisEvidence.noSpeech; delete parameters.analysisEvidence.noSpeechReason;
      parameters.analysisEvidence.referenceCoverage = { mode, omittedSegments: mode === 'audio-visual' || mode === 'no-audio' ? 0 : 2 };
      if (mode === 'no-audio') Object.assign(parameters.analysisEvidence, { noSpeech: true, noSpeechReason: 'no-audio-track' });
      if (mode === 'visual-only' || mode === 'no-audio') delete parameters.analysisEvidence.transcript;
      await saveEvidence();
      batch = await call('GET', path);
      const summary = batch.items[0].adaptationSummary;
      assert.equal(summary.version, 1);
      assert.equal(summary.status, 'pending');
      assert.equal(summary.coverage.mode, mode);
      assert.ok(summary.methods.every((m: any) => m.available));
      assert.equal(JSON.stringify(summary).includes(secret), false);
      assert.equal(batch.items[0].draft.analysisByFrame, undefined);
      assert.equal(batch.items[0].draft.analysisTaskId, undefined);
    }
    const poisoned = await call('PATCH', path + '/items/' + item, { revision: batch.items[0].revision,
      draft: { adaptationSummary: { version: 1, coverage: { mode: secret } } } });
    assert.equal(poisoned.items[0].draft.adaptationSummary, undefined);
    assert.equal(poisoned.items[0].adaptationSummary.coverage.mode, 'no-audio');
    const versions = await call('GET', '/api/v1/generation-tasks/' + task + '/versions');
    assert.equal(JSON.stringify(versions).includes(secret), false);
    await call('GET', '/api/v1/fission-pipeline/transcripts/' + task, undefined, 403);
    token = (await createSession(other, workspace)).token;
    await call('GET', path, undefined, 404);
    token = (await createSession(owner, workspace)).token;
    await query("UPDATE memberships SET role='platform_admin' WHERE user_id=$1", [owner]);
    token = (await createSession(owner, workspace)).token;
    assert.equal((await call('GET', path)).items[0].adaptationSummary.coverage.mode, 'no-audio');
    assert.ok(JSON.stringify(await call('GET', '/api/v1/generation-tasks/' + task + '/versions')).includes(secret), 'admin diagnostics remain accessible');
    await query('UPDATE assets SET deleted_at=now() WHERE id=$1', [asset]);
    const missing = (await call('GET', path)).items[0].adaptationSummary;
    assert.equal(missing.coverage.mode, 'unknown');
    assert.ok(missing.methods.every((m: any) => !m.available));
    await query('UPDATE assets SET deleted_at=NULL WHERE id=$1', [asset]);
    parameters.analysisEvidence.noSpeechReason = 'unverified';
    await saveEvidence();
    assert.equal((await call('GET', path)).items[0].adaptationSummary.coverage.mode, 'unknown');
    await query("UPDATE generation_tasks SET parameters='{}'::jsonb WHERE id=$1", [task]);
    assert.equal((await call('GET', path)).items[0].adaptationSummary, undefined, 'legacy reads do not manufacture a summary');
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n, 1);
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_quotes'))!.rows[0].n, 0);
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n, 0);
  } finally {
    await app.close();
    await dispose();
  }
});
