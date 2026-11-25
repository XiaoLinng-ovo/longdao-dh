import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { sweepTimedOutGenerationTasks } from '../apps/server/src/modules/generation-timeout.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';

test('reference analysis: audio degradation, checkpoint reuse, single vision attempt and bounded recovery', {
  skip: !process.env.DATABASE_URL, timeout: 120000,
}, async t => {
  const dispose = await billingTestDatabase();
  const storage = getObjectStorage();
  const saved = { isConfigured: storage.isConfigured, readObject: storage.readObject, putObject: storage.putObject };
  const objects = new Map<string, Buffer>();
  storage.isConfigured = () => true;
  storage.readObject = async (_bucket, key) => { const bytes = objects.get(key); assert.ok(bytes); return bytes; };
  storage.putObject = async p => { const bytes = Buffer.from(p.body); objects.set(p.objectKey, bytes); return { bucket: 'fixture', objectKey: p.objectKey, byteSize: bytes.length }; };
  let asrCalls = 0, proofreadCalls = 0, failProofread = false, uncertain = true, failVision = true, noSpeech = false;
  let rangeOnly = false, missingAnalysis = false;
  const visionRequests: string[] = [];
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    let output: unknown;
    if (req.url === '/v1/audio/transcriptions') {
      if (noSpeech) { asrCalls++; res.writeHead(422, { 'content-type': 'application/json' }).end(JSON.stringify({ detail: '未检测到可识别口播，请确认原片有清晰人声' })); return; }
      asrCalls++; output = { segments: [{ start: 0.2, end: 3.5, text: '这个水杯容量五百毫升' }] };
    } else if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (body.model.startsWith('proofread-')) {
        proofreadCalls++;
        if (failProofread) { res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] })); return; }
        output = { corrections: [], issues: uncertain ? [{ index: 0, message: '原音不清晰' }] : [] };
      } else {
        visionRequests.push(JSON.stringify(body.messages));
        if (failVision) { res.writeHead(503).end('{"error":{"message":"fixture busy"}}'); return; }
        output = { scene: 'A green reference scene', shots: [{ sourceStartSeconds: 0, sourceEndSeconds: 5,
          visual: 'Green background', voiceover: '这个水杯容量五百毫升', sellingPoint: 'Original claim, not verified product fact' }],
          creativeMethod: { hookPattern: 'Question', pacing: 'Sampled only', demonstration: 'Product detail', conversion: 'Specifications',
            reusableTechniques: ['Close up'], avoidCopying: ['Original setting'] } };
        if (rangeOnly) output = { scene: 'Green scene', shots: [{ timeRange: '0.079-1.190秒', visual: 'Green background', voiceover: '' }] };
        if (missingAnalysis) output = {};
      }
      output = { choices: [{ message: { content: JSON.stringify(output) } }] };
    } else { res.writeHead(404).end(); return; }
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(output));
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (provider.address() as { port: number }).port;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const target = new URL(String(url));
    assert.ok([new URL(base).origin, 'https://ai.longdaoec.com'].includes(target.origin), 'No external model requests');
    return realFetch(base + target.pathname + target.search, options);
  });
  const org = randomUUID(), workspace = randomUUID(), product = randomUUID(), source = randomUUID(), asset = randomUUID(), user = randomUUID();
  try {
    const video = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=12:d=5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p',
      '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'], { windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
    objects.set('source.mp4', video);
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Reference latency fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Reference latency fixture']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@fixture.invalid', 'Reference fixture']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [user, workspace]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [user]);
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)', [org]);
    await query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)', [product, workspace, '水杯']);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','source.mp4','video','video/mp4',$3,'ready')", [asset, workspace, video.length]);
    await query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)', [source, workspace, product, asset, 'Reference']);
    for (const [capability, model] of [['transcription', 'asr-fixture'], ['transcript_proofread', 'proofread-1'], ['video_analysis', 'vision-fixture']]) {
      await query('INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,enabled) VALUES($1,$2,$3,$4,true)', [capability, base, 'fixture', model]);
      if (capability !== 'transcription') {
        const id = randomUUID();
        await query('INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,$3,$3,$4::jsonb)', [id, org, model, JSON.stringify(encryptSecret('mock-only-key'))]);
        await query('INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,$2,$3)', [org, capability, id]);
      }
    }
    let task = (await query(`INSERT INTO generation_tasks(workspace_id,product_id,video_id,task_type,status,parameters,idempotency_key,created_by)
      VALUES($1,$2,$3,'frame-analysis','queued',$4::jsonb,$5,$6) RETURNING id`, [workspace, product, source,
      JSON.stringify({ workflowVersion: 2, renderMode: 'ai-original', analysisBasis: 'video-frames', transcribeAudio: true, sourceAssetId: asset }), randomUUID(), user]))!.rows[0].id;
    const run = () => processGenerationJob({ data: { taskId: task, workspaceId: workspace, jobType: 'frame-analysis' },
      log: async () => undefined, updateProgress: async () => undefined } as never);
    const row = async () => (await query('SELECT status,progress,error_code,error_message,provider_result FROM generation_tasks WHERE id=$1', [task]))!.rows[0];
    const retry = () => query("UPDATE generation_tasks SET status='queued',retry_count=retry_count+1 WHERE id=$1", [task]);
    const freshAnalysis = async () => {
      task = (await query(`INSERT INTO generation_tasks(workspace_id,product_id,video_id,task_type,status,parameters,idempotency_key,created_by)
        SELECT workspace_id,product_id,video_id,task_type,'queued',parameters,$2,created_by FROM generation_tasks WHERE id=$1 RETURNING id`, [task,randomUUID()]))!.rows[0].id;
    };

    await t.test('uncertain speech is omitted; a vision failure keeps reusable evidence', async () => {
      await run(); const state = await row();
      assert.equal(state.status, 'failed'); assert.equal(state.progress, 60, JSON.stringify(state));
      assert.equal(asrCalls, 1); assert.equal(proofreadCalls, 1); assert.equal(visionRequests.length, 1);
      assert.ok(!visionRequests[0].includes('这个水杯容量五百毫升'));
      assert.deepEqual(state.provider_result.metadata.referenceCoverage, { mode: 'visual-only', omittedSegments: 1 });
      assert.ok(state.provider_result.metadata.frameCheckpoint);
      assert.ok(state.provider_result.metadata.transcriptCheckpoint);
      assert.ok(state.provider_result.metadata.proofreadCheckpoint);
    });
    await t.test('retry reuses frames, transcription and proofreading, and does not persist invented audio', async () => {
      failVision = false;
      await retry(); await run(); const state = await row();
      assert.equal(state.status, 'succeeded'); assert.equal(state.progress, 100);
      assert.equal(state.provider_result.metadata.framesReused, true);
      assert.equal(state.provider_result.metadata.transcriptReused, true);
      assert.equal(state.provider_result.metadata.proofreadReused, true);
      assert.equal(asrCalls, 1); assert.equal(proofreadCalls, 1); assert.equal(visionRequests.length, 2);
      assert.ok(!visionRequests[1].includes('这个水杯容量五百毫升'));
      const version = (await query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1', [task]))!.rows[0];
      assert.equal(version.parameters.aiStructuredOutput.shots[0].voiceover, '');
      assert.equal(version.parameters.analysisEvidence.asrTranscript, undefined);
    });
    await t.test('changing proofread model reruns only proofreading and a vision error is not retried automatically', async () => {
      uncertain = false; failVision = true;
      await query("UPDATE enterprise_ai_configs SET model='proofread-2',runtime_revision=runtime_revision+1 WHERE name='proofread-1'");
      await retry(); await run(); const state = await row();
      assert.equal(state.status, 'failed'); assert.equal(state.progress, 60);
      assert.equal(state.provider_result.metadata.proofreadReused, false);
      assert.equal(asrCalls, 1); assert.equal(proofreadCalls, 2); assert.equal(visionRequests.length, 3);
      assert.ok(visionRequests[2].includes('这个水杯容量五百毫升'));
    });
    await t.test('editing the connection with the same model invalidates proofreading without exposing credentials', async () => {
      await query("UPDATE enterprise_ai_configs SET secret=$1::jsonb,runtime_revision=runtime_revision+1 WHERE name='proofread-1'", [JSON.stringify(encryptSecret('fixture-rotated'))]);
      await retry(); await run(); const state = await row();
      assert.equal(state.status, 'failed'); assert.equal(state.progress, 60);
      assert.equal(state.provider_result.metadata.proofreadReused, false);
      assert.equal(asrCalls, 1); assert.equal(proofreadCalls, 3); assert.equal(visionRequests.length, 4);
      assert.ok(!JSON.stringify(state.provider_result).includes('fixture-rotated'));
    });

    await t.test('a proofreading service failure continues to vision without unreliable speech', async () => {
      failProofread = true;
      await query("UPDATE enterprise_ai_configs SET model='proofread-3',runtime_revision=runtime_revision+1 WHERE name='proofread-1'");
      await retry(); await run(); const state = await row();
      assert.equal(state.status, 'failed'); assert.equal(state.progress, 60);
      assert.equal(state.provider_result.metadata.analysisEvidence.audioWarning.code, 'REFERENCE_PROOFREAD_UNAVAILABLE');
      assert.equal(asrCalls, 1); assert.equal(proofreadCalls, 4); assert.equal(visionRequests.length, 5);
      assert.ok(!visionRequests[4].includes('这个水杯容量五百毫升'));
    });

    await t.test('the reported empty speech 422 still produces a successful visual reference', async () => {
      noSpeech = true; failVision = false;
      await query("UPDATE platform_ai_capabilities SET model='asr-no-speech' WHERE capability='transcription'");
      await retry(); await run(); const state = await row();
      assert.equal(state.status, 'succeeded');
      const evidence = state.provider_result.metadata.analysisEvidence;
      assert.equal(evidence.audioStatus, 'not-detected');
      assert.equal(evidence.audioWarning.code, 'SPEECH_NO_SPEECH');
      assert.equal(evidence.referenceCoverage.mode, 'visual-only');
      assert.equal(evidence.transcript, undefined);
      assert.equal(proofreadCalls, 4);
      assert.equal(visionRequests.length, 6);
      const version = (await query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1', [task]))!.rows[0];
      assert.equal(version.parameters.aiStructuredOutput.shots[0].voiceover, '');
    });

    await t.test('an unavailable ASR service is nonblocking and is not labelled as no speech', async () => {
      const calls = asrCalls;
      await query("UPDATE platform_ai_capabilities SET enabled=false WHERE capability='transcription'");
      await retry(); await run(); const state = await row();
      assert.equal(state.status, 'succeeded', JSON.stringify(state));
      assert.equal(state.provider_result.metadata.analysisEvidence.audioStatus, 'unavailable');
      assert.equal(state.provider_result.metadata.analysisEvidence.audioWarning.code, 'SPEECH_NOT_CONFIGURED');
      assert.equal(state.provider_result.metadata.analysisEvidence.noSpeech, undefined);
      assert.equal(asrCalls, calls);
    });

    await t.test('visual-only references remain valid when transcription was explicitly skipped', async () => {
      const calls = asrCalls;
      await query("UPDATE generation_tasks SET parameters=jsonb_set(parameters,'{transcribeAudio}','false') WHERE id=$1", [task]);
      await retry(); await run(); const state = await row();
      assert.equal(state.status, 'succeeded', JSON.stringify(state));
      assert.equal(state.provider_result.metadata.analysisEvidence.audioWarning.code, 'REFERENCE_AUDIO_SKIPPED');
      assert.equal(asrCalls, calls);
    });

    await t.test('reported visual-only range response persists without a selling point or complete method', async () => {
      rangeOnly = true;
      await freshAnalysis(); await run(); const state = await row();
      assert.equal(state.status, 'succeeded', JSON.stringify(state));
      const version = (await query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1', [task]))!.rows[0];
      assert.equal(version.parameters.aiStructuredOutput.shots[0].sourceEndSeconds, 1.19);
      assert.equal(version.parameters.aiStructuredOutput.shots[0].voiceover, '');
      assert.equal(version.parameters.aiStructuredOutput.shots[0].sellingPoint, '');
      rangeOnly = false;
    });
    await t.test('missing analysis is explicitly product-only guidance, not a failed generation or invented observation', async () => {
      missingAnalysis = true;
      await freshAnalysis(); await run(); const state = await row();
      assert.equal(state.status, 'succeeded', JSON.stringify(state));
      const version = (await query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1', [task]))!.rows[0];
      assert.equal(version.parameters.aiStructuredOutput.referenceAnalysis.status, 'unavailable');
      assert.equal(version.parameters.aiStructuredOutput.referenceAnalysis.basis, 'product-only');
      assert.deepEqual(version.parameters.aiStructuredOutput.shots, []);
      missingAnalysis = false;
    });

    await t.test('V2 deadline and lost heartbeat fail once without changing legacy or healthy jobs', async () => {
      const insert = async (type: string, version: number, start: string, updated: string) => (await query(`INSERT INTO generation_tasks
        (workspace_id,task_type,status,started_at,updated_at,timeout_seconds,max_retries,progress,parameters,provider_result,idempotency_key)
        VALUES($1,$2,'running',now()-$3::interval,now()-$4::interval,1800,3,40,$5::jsonb,'{"metadata":{"retainedCheckpoint":true}}',$6) RETURNING id`,
        [workspace, type, start, updated, JSON.stringify({ workflowVersion: version, renderMode: 'ai-original' }), randomUUID()]))!.rows[0].id;
      const deadline = await insert('frame-analysis', 2, '11 minutes', '0 seconds');
      const orphan = await insert('frame-analysis', 2, '3 minutes', '121 seconds');
      const healthy = await insert('frame-analysis', 2, '3 minutes', '0 seconds');
      const legacy = await insert('frame-analysis', 1, '11 minutes', '11 minutes');
      const script = await insert('storyboard', 2, '11 minutes', '0 seconds');
      const legacyExpired = await insert('frame-analysis', 1, '31 minutes', '31 minutes');
      const outcome = await sweepTimedOutGenerationTasks();
      const states = (await query('SELECT id,status,progress,retry_count,error_code,provider_result FROM generation_tasks WHERE id=ANY($1::uuid[])',
        [[deadline, orphan, healthy, legacy, script, legacyExpired]]))!.rows;
      const get = (id: string) => states.find(s => s.id === id)!;
      for (const id of [deadline, orphan]) {
        assert.equal(get(id).status, 'failed'); assert.equal(get(id).progress, 40); assert.equal(get(id).retry_count, 0);
        assert.equal(get(id).provider_result.metadata.retainedCheckpoint, true);
        assert.ok(!outcome.requeue.some(q => q.id === id));
        assert.equal((await query("SELECT count(*)::int n FROM outbox_events WHERE payload->>'taskId'=$1 AND event_type='generation.failed'", [id]))!.rows[0].n, 1);
      }
      assert.equal(get(deadline).error_code, 'GENERATION_TIMEOUT');
      assert.equal(get(orphan).error_code, 'GENERATION_WORKER_INTERRUPTED');
      for (const id of [healthy, legacy, script]) assert.equal(get(id).status, 'running');
      assert.equal(get(legacyExpired).status, 'queued'); assert.equal(get(legacyExpired).retry_count, 1);
      assert.equal((await sweepTimedOutGenerationTasks()).result.scanned, 0);
    });
  } finally {
    Object.assign(storage, saved);
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await dispose();
  }
});
