import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeAudioDirection, ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { videoConfig } from '../apps/server/src/modules/fission-original.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { extractOriginalBoundaryFrames } from '../apps/server/src/infrastructure/original-boundary-frames.ts';
import { validateOriginalPlan, type OriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { originalShot, originalShotIdentity, videoExecutionFingerprint } from '../apps/server/src/modules/original-shot-service.ts';
import { preflightOriginalShots } from '../apps/server/src/modules/original-shot-recovery.ts';
import { persistGenerationOutputs } from '../apps/server/src/workers/generation.ts';

test('task-wide recovery preflight is read-only and precedes new paid work', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const restore = await billingTestDatabase();
  const storage = getObjectStorage(), objects = new Map<string, Buffer>();
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(new URL(String(input)).hostname, '127.0.0.1', 'recovery fixture must never contact a live provider');
    return originalFetch(input, init);
  });
  let providerRequests = 0, reads = 0;
  const provider = createServer((req, res) => { providerRequests++; req.resume(); res.writeHead(500); res.end('Unexpected provider call'); });
  t.mock.method(storage, 'readObject', async (_bucket: string, key: string) => {
    reads++;
    const bytes = objects.get(key);
    if (!bytes) throw new Error('sensitive storage path');
    return Buffer.from(bytes);
  });
  t.mock.method(storage, 'putObject', async () => { throw new Error('Preflight must never upload'); });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  try {
    const org = randomUUID(), workspaceId = randomUUID(), foreignWorkspace = randomUUID(), configId = randomUUID(), userId = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Recovery fixture']);
    for (const id of [workspaceId, foreignWorkspace]) await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, org, 'Recovery fixture']);
    const baseUrl = 'http://127.0.0.1:' + (provider.address() as { port: number }).port;
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@verification.invalid', 'Recovery fixture']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [userId, workspaceId]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')", [org, userId]);
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)', [org]);
    await query('INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,$3,$4,$5::jsonb)',
      [configId, org, 'Recovery fixture', 'minimax-h3', JSON.stringify(encryptSecret('fixture-private-key'))]);
    await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_generation',$2)", [org, configId]);
    const config = await videoConfig(workspaceId);
    const brief = { name: 'Shirt', facts: ['Cotton'], appearance: 'White shirt', prohibitedClaims: '', imageAssetIds: [randomUUID()] };
    const shot = (index: number) => ({ index, durationSeconds: 4, visual: 'White shirt', videoPrompt: 'White shirt closeup', voiceover: 'Cotton shirt', sellingPoint: 'Cotton', factIds: [1] });
    const plans = [validateOriginalPlan({ title: 'Shirt', creativeConcept: 'New shirt scene', adaptationNotes: 'Original scene', publishCopy: 'Cotton', shots: [shot(1), shot(2)] }, brief, '', [], 8)];
    const clip = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=10:d=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'],
    { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
    const { manifest } = await extractOriginalBoundaryFrames(clip, 4);
    const task = async (currentPlans = plans) => {
      const id = randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,'product-video','running',$3,$4::jsonb,$5)",
        [id, workspaceId, randomUUID(), JSON.stringify({ renderMode: 'ai-original', durationSeconds: currentPlans[0].shots.reduce((sum, s) => sum + s.durationSeconds, 0) }), userId]);
      return id;
    };
    const seed = async (taskId: string, index: number, options: { variant?: number; assetWorkspace?: string; metadata?: unknown; legacy?: boolean; pending?: boolean; jobOnly?: boolean } = {}) => {
      const variant = options.variant ?? 1, assetId = randomUUID(), key = randomUUID();
      const identity = originalShotIdentity({ shot: plans[0].shots[index - 1], brief, config });
      if (!options.pending && !options.jobOnly) {
        objects.set(key, clip);
        await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture',$3,'video','video/mp4',$4,'ready',$5::jsonb)",
          [assetId, options.assetWorkspace ?? workspaceId, key, clip.length, JSON.stringify(options.metadata ?? { boundaryFrames: manifest, unrelated: 'keep' })]);
      }
      await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [workspaceId, taskId, variant, index, options.legacy ? identity.legacyHash : identity.hash,
          options.pending ? null : 'paid-existing', options.pending || options.jobOnly ? null : assetId, videoExecutionFingerprint(config)]);
      return { assetId, key };
    };
    const check = (taskId: string, currentPlans: OriginalPlan[] = plans) => preflightOriginalShots({ workspaceId, taskId, plans: currentPlans, brief, config });
    const snapshot = async (id: string) => (await query('SELECT to_jsonb(s) AS row FROM fission_original_shots s WHERE task_id=$1 ORDER BY variant_index,shot_index', [id]))!.rows;
    const rejectsAt = async (id: string, code: string, currentPlans = plans, location = '第 1 版镜头 2') => {
      const before = await snapshot(id);
      await assert.rejects(() => check(id, currentPlans), (error: any) => error.code === code && error.message.includes(location));
      assert.deepEqual(await snapshot(id), before, 'preflight must preserve all paid checkpoint fields');
      assert.equal(providerRequests, 0);
    };

    await t.test('classifies new, cached and GET-only resume segments without writes', async () => {
      const id = await task();
      assert.deepEqual(await check(id), { totalShots: 2, reusableShots: 0, resumableShots: 0, newShots: 2, legacyBoundaryShots: 0 });
      await seed(id, 1);
      await seed(id, 2, { jobOnly: true });
      const before = await snapshot(id);
      assert.deepEqual(await check(id), { totalShots: 2, reusableShots: 1, resumableShots: 1, newShots: 0, legacyBoundaryShots: 0 });
      assert.deepEqual(await snapshot(id), before);
    });
    await t.test('retains the established exact-v1 and legacy hash formats', () => {
      const current = plans[0].shots[0];
      const legacyHash = createHash('sha256').update(JSON.stringify({ shot: current, brief, model: config.model, configId: config.configId, size: config.size })).digest('hex');
      const hash = createHash('sha256').update(JSON.stringify({ legacyHash, durationPolicy: 'exact-v1', requestedSeconds: 4 })).digest('hex');
      assert.deepEqual(originalShotIdentity({ shot: current, brief, config }), { legacyHash, hash, requestedSeconds: 4 });
    });
    await t.test('catches a changed late segment while the earlier segment is still unsubmitted', async () => {
      const id = await task(), saved = await seed(id, 2);
      objects.set(saved.key, Buffer.concat([clip, Buffer.from('replaced')]));
      await rejectsAt(id, 'VIDEO_SHOT_CONTENT_CHANGED');
      assert.equal((await snapshot(id)).length, 1, 'no new checkpoint for the first segment');
    });
    await t.test('checks every version, not just the first one', async () => {
      const id = await task(), saved = await seed(id, 2, { variant: 2 });
      objects.set(saved.key, Buffer.concat([clip, Buffer.from('replaced')]));
      await rejectsAt(id, 'VIDEO_SHOT_CONTENT_CHANGED', [plans[0], plans[0]], '第 2 版镜头 2');
    });
    await t.test('validates old missing manifests without saving a new baseline', async () => {
      const id = await task(), saved = await seed(id, 2, { metadata: { unrelated: 'keep' }, legacy: true });
      const before = await snapshot(id);
      assert.deepEqual(await check(id), { totalShots: 2, reusableShots: 1, resumableShots: 0, newShots: 1, legacyBoundaryShots: 1 });
      assert.deepEqual(await snapshot(id), before);
      assert.deepEqual((await query('SELECT metadata FROM assets WHERE id=$1', [saved.assetId]))!.rows[0].metadata, { unrelated: 'keep' });
      objects.set(saved.key, Buffer.from('invalid'));
      await rejectsAt(id, 'VIDEO_SHOT_BOUNDARY_INVALID');
    });
    await t.test('old five-second plans retain their paid eight-second source duration', async () => {
      const fiveSecondPlans = [{ ...plans[0], shots: [{ ...plans[0].shots[0], durationSeconds: 5 }] }];
      const id = await task(fiveSecondPlans), saved = await seed(id, 1, { legacy: true });
      const eightSeconds = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=10:d=8',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'],
      { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
      const { manifest: eightBoundary } = await extractOriginalBoundaryFrames(eightSeconds, 8);
      objects.set(saved.key, eightSeconds);
      const identity = originalShotIdentity({ shot: fiveSecondPlans[0].shots[0], brief, config });
      await query('UPDATE fission_original_shots SET plan_hash=$2 WHERE task_id=$1', [id, identity.legacyHash]);
      await query("UPDATE assets SET metadata=jsonb_set(metadata,'{boundaryFrames}',$2::jsonb) WHERE id=$1", [saved.assetId, JSON.stringify(eightBoundary)]);
      const before = await snapshot(id);
      assert.equal((await check(id, fiveSecondPlans)).reusableShots, 1, 'validate the eight-second paid clip, not a newly invented five-second request');
      assert.deepEqual(await snapshot(id), before);
      await query('UPDATE fission_original_shots SET plan_hash=$2 WHERE task_id=$1', [id, identity.hash]);
      await rejectsAt(id, 'VIDEO_SHOT_DURATION_CHANGED', fiveSecondPlans, '第 1 版镜头 1');
    });
    await t.test('rejects malformed manifests, JSON null and duration mismatch without overwriting', async () => {
      for (const boundaryFrames of [null, { ...manifest, version: 'future' }, { ...manifest, durationSeconds: 5 }]) {
        const id = await task(), saved = await seed(id, 2, { metadata: { boundaryFrames } });
        await rejectsAt(id, boundaryFrames && boundaryFrames.durationSeconds === 5 ? 'VIDEO_SHOT_DURATION_CHANGED' : 'VIDEO_SHOT_BOUNDARY_INVALID');
        assert.deepEqual((await query('SELECT metadata FROM assets WHERE id=$1', [saved.assetId]))!.rows[0].metadata, { boundaryFrames });
      }
    });
    await t.test('rejects missing objects, deleted assets and cross-workspace assets', async () => {
      const id = await task(), missing = await seed(id, 2);
      objects.delete(missing.key);
      await rejectsAt(id, 'VIDEO_SHOT_CACHE_UNREADABLE');
      await query("UPDATE assets SET status='deleted',deleted_at=now() WHERE id=$1", [missing.assetId]);
      await rejectsAt(id, 'VIDEO_SHOT_ASSET_UNAVAILABLE');
      const foreign = await task();
      await seed(foreign, 2, { assetWorkspace: foreignWorkspace });
      const oldReads = reads;
      await rejectsAt(foreign, 'VIDEO_SHOT_ASSET_UNAVAILABLE');
      assert.equal(reads, oldReads, 'never read another workspace object');
    });
    await t.test('blocks uncertain submissions, changed identities and removed shots before reading media', async () => {
      const uncertain = await task(); await seed(uncertain, 2, { pending: true });
      await rejectsAt(uncertain, 'VIDEO_SUBMISSION_UNCERTAIN');
      const id = await task(); await seed(id, 2);
      const oldReads = reads;
      const edited = [{ ...plans[0], shots: plans[0].shots.map(s => s.index === 2 ? { ...s, videoPrompt: 'Changed' } : s) }];
      await rejectsAt(id, 'VIDEO_SHOT_PLAN_CHANGED', edited);
      await rejectsAt(id, 'VIDEO_SHOT_PLAN_CHANGED', [{ ...plans[0], shots: [plans[0].shots[0]] }]);
      await query("UPDATE fission_original_shots SET provider_config_fingerprint='different' WHERE task_id=$1", [id]);
      await rejectsAt(id, 'VIDEO_RESUME_CONFIG_CHANGED');
      assert.equal(reads, oldReads);
    });
    await t.test('native recovery validates a saved late shot before any new paid work and leaves checkpoints intact', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'longdao-native-recovery-'));
      const nativeConfig = { ...config, audioMode: 'model-native' as const, executionPolicy: ORIGINAL_EXECUTION_POLICY };
      const nativeDirections = plans.map(plan => nativeAudioDirection(plan));
      const seedNative = async (id: string, index: number, bytes: Buffer) => {
        const assetId = randomUUID(), key = randomUUID();
        const { manifest: boundaryFrames } = await extractOriginalBoundaryFrames(bytes, 4);
        const identity = originalShotIdentity({ shot: plans[0].shots[index - 1], brief,
          config: { ...nativeConfig, nativeAudio: nativeDirections[0] } });
        objects.set(key, bytes);
        await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture',$3,'video','video/mp4',$4,'ready',$5::jsonb)",
          [assetId, workspaceId, key, bytes.length, JSON.stringify({ boundaryFrames })]);
        await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint) VALUES($1,$2,1,$3,$4,$5,$6,$7)',
          [workspaceId, id, index, identity.hash, 'native-paid-existing', assetId, videoExecutionFingerprint(nativeConfig)]);
      };
      const checkNative = (taskId: string,exactDuration=false) => preflightOriginalShots({ workspaceId, taskId, plans, brief, config: nativeConfig, nativeDirections,exactDuration });
      try {
        for (const [name, audioSeconds] of [['good', 4], ['bad', 4.2]] as const) {
          execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=24:d=4',
            '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=' + audioSeconds,
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', join(directory, name + '.mp4')],
          { windowsHide: true, timeout: 30000 });
        }
        const good = await readFile(join(directory, 'good.mp4')), bad = await readFile(join(directory, 'bad.mp4'));
        const invalidId = await task(); await seedNative(invalidId, 2, bad);
        const invalidBefore = await snapshot(invalidId);
        await assert.rejects(() => checkNative(invalidId), (error: any) => {
          assert.equal(error.code, 'ORIGINAL_NATIVE_AV_OUT_OF_SYNC'); assert.equal(error.details.shotIndex, 2);
          assert.equal(error.details.variantIndex, 1); assert.ok(error.details.avDifferenceSeconds > 0.15); return true;
        });
        assert.deepEqual(await snapshot(invalidId), invalidBefore);
        assert.equal(invalidBefore.length, 1, 'first shot must remain unsubmitted');
        const validId = await task(); await seedNative(validId, 1, good); await seedNative(validId, 2, good);
        const validBefore = await snapshot(validId);
        assert.equal((await checkNative(validId)).reusableShots, 2);
        await assert.rejects(()=>checkNative(validId,true),{code:'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT'});
        assert.equal((await checkNative(validId)).reusableShots,2,'strict rejection must not poison native-preserving recovery');
        assert.deepEqual(await snapshot(validId), validBefore);
        assert.equal(providerRequests, 0, 'native recovery never quotes, submits, or redoes existing clips');
      } finally { await rm(directory, { recursive: true, force: true }); }
    });
    await t.test('v2 recovery decodes all cached clips with the same total budget as rendering and preserves paid identities', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'native-recovery-v2-'));
      try {
        execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v','error','-y','-f','lavfi','-i','testsrc2=s=64x64:r=24:d=4.2',
          '-f','lavfi','-i','sine=sample_rate=48000:duration=4.2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ac','2',join(directory,'source.mp4')], { windowsHide:true,timeout:30000 });
        const bytes=await readFile(join(directory,'source.mp4'));
        const {manifest}=await extractOriginalBoundaryFrames(bytes,4);
        const current=[validateOriginalPlan({...plans[0],shots:[shot(1),shot(2),shot(3)]},brief,'',[],12)];
        const nativeConfig={...config,audioMode:'model-native' as const,executionPolicy:ORIGINAL_EXECUTION_POLICY};
        const directions=current.map(plan=>nativeAudioDirection(plan));
        const id=await task(current);
        for(const s of current[0].shots) {
          const assetId=randomUUID(),key=randomUUID();objects.set(key,bytes);
          const identity=originalShotIdentity({shot:s,brief,config:{...nativeConfig,nativeAudio:directions[0]}});
          await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture',$3,'video','video/mp4',$4,'ready',$5::jsonb)",[assetId,workspaceId,key,bytes.length,JSON.stringify({boundaryFrames:manifest})]);
          await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id,provider_config_fingerprint) VALUES($1,$2,1,$3,$4,$5,$6,$7)',[workspaceId,id,s.index,identity.hash,'native-paid-'+s.index,assetId,videoExecutionFingerprint(nativeConfig)]);
        }
        const before=await snapshot(id);
        const args={workspaceId,taskId:id,plans:current,brief,config:nativeConfig,nativeDirections:directions};
        await assert.rejects(()=>preflightOriginalShots(args),{code:'ORIGINAL_NATIVE_ADJUSTMENT_LIMIT'});
        assert.equal((await preflightOriginalShots({...args,mediaTimingPolicyVersion:2})).reusableShots,3);
        assert.equal((await preflightOriginalShots({...args,mediaTimingPolicyVersion:3})).reusableShots,3);
        await assert.rejects(()=>preflightOriginalShots({...args,mediaTimingPolicyVersion:2,exactDuration:true}),{code:'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT'});
        assert.deepEqual(await snapshot(id),before);assert.equal(providerRequests,0);
      } finally { await rm(directory,{recursive:true,force:true}); }
    });
    await t.test('worker runs preflight before speech or the first video request', async () => {
      const id = await task(), saved = await seed(id, 2);
      objects.set(saved.key, Buffer.concat([clip, Buffer.from('changed')]));
      const params = { taskId: id, workspaceId, provider: 'fixture', model: config.model, promptVersion: null,
        providerResult: { outputReferences: { structured: plans[0] } }, costAmountNumber: null, costCurrency: 'CNY',
        original: { brief, evidence: {}, images: [], speech: { baseUrl, apiKey: 'fixture-private-key', model: 'fixture', voice: 'fixture' } } };
      // Only the fields reached before preflight are needed; missing images make a late integration fail loudly.
      await assert.rejects(() => persistGenerationOutputs(params as unknown as Parameters<typeof persistGenerationOutputs>[0]),
        (error: any) => error.code === 'VIDEO_SHOT_CONTENT_CHANGED' && error.message.includes('第 1 版镜头 2'));
      assert.equal(providerRequests, 0, 'neither TTS nor new video generation may run first');
      assert.equal((await snapshot(id)).length, 1);
    });
    const worker = (id: string, originalOverrides: Record<string, unknown> = {}) => persistGenerationOutputs({
      taskId: id, workspaceId, provider: 'fixture', model: config.model, promptVersion: null,
      providerResult: { outputReferences: { structured: plans[0] } }, costAmountNumber: null, costCurrency: 'CNY',
      original: { brief, evidence: {}, images: [], speech: { baseUrl, apiKey: 'fixture-private-key', model: 'fixture', voice: 'fixture' }, ...originalOverrides },
    } as unknown as Parameters<typeof persistGenerationOutputs>[0]);
    await t.test('cancelled native tasks stop before storage, optional checks or paid work', async child => {
      const id=await task();
      await query("UPDATE enterprise_ai_configs SET model='seedance-2.0-mini' WHERE id=$1",[configId]);
      await query("INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,enabled) VALUES('transcription',$1,'fixture','fixture-asr',true)",[baseUrl]);
      await query("UPDATE generation_tasks SET parameters=parameters||$2::jsonb,status='cancelled' WHERE id=$1",[id,JSON.stringify({audioMode:'model-native',executionPolicy:ORIGINAL_EXECUTION_POLICY})]);
      let checks=0;
      child.mock.method(globalThis,'fetch',async()=>{checks++;throw new Error('Cancelled task must not make network calls');});
      try{
        await assert.rejects(()=>worker(id),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
        assert.equal(checks,0);assert.equal(providerRequests,0);assert.deepEqual(await snapshot(id),[]);
      }finally{
        child.mock.restoreAll();
        await query('DELETE FROM platform_ai_capabilities WHERE capability=$1',['transcription']);
        await query("UPDATE enterprise_ai_configs SET model='minimax-h3' WHERE id=$1",[configId]);
      }
    });
    await t.test('worker stops legacy recovery decoding before speech, new checkpoints or backfill', async child => {
      const id = await task(), saved = await seed(id, 2, { metadata: { unrelated: 'keep' }, legacy: true });
      const before = await snapshot(id), oldReads = reads;
      const spawn = childProcess.spawn;
      let pid: number | undefined, cancellation: Promise<unknown> | undefined;
      child.mock.method(childProcess, 'spawn', (binary: string, args: readonly string[], options: object) => {
        if (binary === (process.env.FFPROBE_PATH || 'ffprobe') && args.includes('-show_frames')) {
          const processFixture = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
          pid = processFixture.pid;
          cancellation = query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1", [id]);
          return processFixture;
        }
        return spawn(binary, args, options);
      });
      syncBuiltinESMExports();
      try {
        await assert.rejects(() => worker(id), (error: any) => /任务已停止/.test(error.message) && error.code !== 'VIDEO_SHOT_BOUNDARY_INVALID');
        await cancellation;
        assert.ok(pid); assert.throws(() => process.kill(pid!, 0), { code: 'ESRCH' });
        assert.equal((await query('SELECT status FROM generation_tasks WHERE id=$1', [id]))!.rows[0].status, 'cancelled');
        assert.deepEqual((await query('SELECT metadata FROM assets WHERE id=$1', [saved.assetId]))!.rows[0].metadata, { unrelated: 'keep' });
        assert.deepEqual(await snapshot(id), before);
        assert.equal(reads, oldReads + 1); assert.equal(providerRequests, 0);
      } finally { child.mock.restoreAll(); syncBuiltinESMExports(); }
    });
    await t.test('worker blocks storage-full before speech, references or any new checkpoint', async child => {
      const id = await task(), before = await snapshot(id);
      let probes = 0, cleanups = 0;
      child.mock.method(storage, 'putObject', async () => { probes++; throw Object.assign(new Error('private disk path'), { code: 'XMinioStorageFull' }); });
      child.mock.method(storage, 'deleteObject', async () => { cleanups++; return true; });
      await assert.rejects(() => worker(id), { code: 'STORAGE_CAPACITY_EXCEEDED', statusCode: 503 });
      assert.equal(probes, 1); assert.equal(cleanups, 1);
      assert.equal(providerRequests, 0);
      assert.deepEqual(await snapshot(id), before);
    });
    await t.test('storage failure preserves paid provider jobs exactly', async child => {
      const id = await task(); await seed(id, 2, { jobOnly: true });
      const before = await snapshot(id);
      child.mock.method(storage, 'putObject', async () => { throw Object.assign(new Error('private access'), { name: 'AccessDenied' }); });
      child.mock.method(storage, 'deleteObject', async () => true);
      await assert.rejects(() => worker(id), { code: 'STORAGE_ACCESS_DENIED' });
      assert.deepEqual(await snapshot(id), before);
      assert.equal(providerRequests, 0);
    });
    await t.test('worker requires successful readback and cleanup before proceeding', async child => {
      const id = await task();
      let probeKey = '', deletes = 0, cleanupAllowed = false;
      child.mock.method(storage, 'putObject', async request => {
        probeKey = request.objectKey; objects.set(probeKey, Buffer.from(request.body));
        return { bucket: storage.defaultBucket, objectKey: probeKey, byteSize: objects.get(probeKey)!.length };
      });
      child.mock.method(storage, 'deleteObject', async (_bucket: string, key: string) => {
        deletes++; if (!cleanupAllowed) return false;
        objects.delete(key); return true;
      });
      await assert.rejects(() => worker(id), { code: 'STORAGE_PREFLIGHT_CLEANUP_FAILED' });
      assert.equal(deletes, 1); assert.equal(providerRequests, 0);
      objects.delete(probeKey);
      cleanupAllowed = true;
      // A sentinel getter proves execution reaches preparation only after all three storage operations.
      const sentinel = new Error('AFTER_STORAGE_PREFLIGHT');
      const params = { brief, evidence: {} };
      Object.defineProperty(params, 'speech', { get(): never { throw sentinel; } });
      await assert.rejects(() => persistGenerationOutputs({
        taskId: id, workspaceId, provider: 'fixture', model: config.model, promptVersion: null,
        providerResult: { outputReferences: { structured: plans[0] } }, costAmountNumber: null, costCurrency: 'CNY', original: params,
      } as unknown as Parameters<typeof persistGenerationOutputs>[0]), error => error === sentinel);
      assert.equal(objects.has(probeKey), false);
      assert.equal((await snapshot(id)).length, 0);
      assert.equal(providerRequests, 0);
    });
    await t.test('worker saves decoded assembly report on both asset and material without resubmitting cached shots', async child => {
      const id = await task(), first = await seed(id, 1); await seed(id, 2);
      const before = await snapshot(id), productId = randomUUID(), videoId = randomUUID();
      const image = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], { windowsHide: true });
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'image','image/png',$4,'ready')", [brief.imageAssetIds[0], workspaceId, randomUUID(), image.length]);
      await query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [productId, workspaceId, brief.name, JSON.stringify({ fissionProductBrief: brief })]);
      await query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)', [videoId, workspaceId, productId, first.assetId, 'Source fixture']);
      await query('UPDATE generation_tasks SET product_id=$2,video_id=$3 WHERE id=$1', [id, productId, videoId]);
      const executionToken=randomUUID();
      await query('UPDATE generation_tasks SET input_snapshot=$2::jsonb,execution_token=$3 WHERE id=$1',[id,JSON.stringify({version:1,
        source:{videoId,assetId:first.assetId,productId},brief,method:{},evidence:{},analysisTaskId:randomUUID(),imageAssetIds:brief.imageAssetIds}),executionToken]);
      await query('UPDATE products SET metadata=$2::jsonb WHERE id=$1',[productId,JSON.stringify({fissionProductBrief:{...brief,appearance:'New appearance after submission',revision:'new-revision'}})]);
      child.mock.method(storage, 'isConfigured', () => true);
      child.mock.method(storage, 'ensureBucket', async () => storage.defaultBucket);
      child.mock.method(storage, 'inspectObject', async (_bucket: string, key: string) =>
        objects.has(key) ? { byteSize: objects.get(key)!.length } : null);
      child.mock.method(storage, 'putObject', async request => {
        const bytes = Buffer.from(request.body); objects.set(request.objectKey, bytes);
        return { bucket: storage.defaultBucket, objectKey: request.objectKey, byteSize: bytes.length };
      });
      child.mock.method(storage, 'deleteObject', async (_bucket: string, key: string) => objects.delete(key));
      const wav = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.5', '-f', 'wav', 'pipe:1'], { windowsHide: true });
      let speechCalls = 0;
      const speechServer = createServer((req, res) => { speechCalls++; req.resume(); res.setHeader('content-type', 'audio/wav'); res.end(wav); });
      await new Promise<void>(resolve => speechServer.listen(0, '127.0.0.1', resolve));
      try {
        await withGenerationExecution(executionToken,()=>worker(id, { images: [{ bytes: image, mimeType: 'image/png' }], source: { videoId, assetId: first.assetId },
          speech: { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (speechServer.address() as { port: number }).port, apiKey: 'fixture', speechModel: 'fixture', voice: 'fixture' } }));
        const completed=(await query('SELECT status,progress,output_asset_id FROM generation_tasks WHERE id=$1',[id]))!.rows[0];
        assert.equal(completed.status,'succeeded');assert.equal(completed.progress,100);assert.ok(completed.output_asset_id);
        const versions=(await query('SELECT count(*)::int n FROM generation_versions WHERE task_id=$1',[id]))!.rows[0].n;
        const uploadedObjects=objects.size;
        await withGenerationExecution(executionToken,()=>worker(id));
        assert.equal((await query('SELECT count(*)::int n FROM generation_versions WHERE task_id=$1',[id]))!.rows[0].n,versions);
        assert.equal(objects.size,uploadedObjects,'a committed output must never rerender or upload again');
        const saved = (await query(`SELECT a.metadata,a.object_key AS key,v.metadata AS material_metadata FROM generation_tasks t JOIN assets a ON a.id=t.output_asset_id JOIN video_materials v ON v.asset_id=a.id WHERE t.id=$1`, [id]))!.rows[0];
        const report = saved.metadata.assemblyIntegrity;
        assert.equal(report.version, 'decoded-assembly-v1'); assert.equal(report.frameCount, 192);
        assert.equal(report.joins[0].next.timestampSeconds, 4); assert.equal(report.continuity, 'not-assessed');
        assert.equal(report.sourceSha256, createHash('sha256').update(objects.get(saved.key)!).digest('hex'));
        assert.deepEqual(saved.material_metadata.assemblyIntegrity, report);
        assert.equal(saved.metadata.audioIntegrity.version,'continuous-audio-v1');
        assert.equal(saved.metadata.audioIntegrity.sampleCount,8*48000);
        assert.ok(saved.metadata.audioIntegrity.encoderPaddingSamples<1024);
        assert.equal(saved.metadata.audioIntegrity.segments[1].startSample,4*48000);
        assert.deepEqual(saved.material_metadata.audioIntegrity,saved.metadata.audioIntegrity);
        assert.deepEqual(saved.metadata.timeline.map((item: any) => item.frameTiming),[0,96].map(startFrame=>({
          version:'frame-grid-v1',frameRate:24,startFrame,endFrame:startFrame+96,requestedDurationSeconds:4,quantizationSeconds:0,
        })));
        assert.deepEqual(saved.metadata.timeline.map((item: any) => item.speechTiming),[0,4].map(start=>({
          method:'tts-duration-estimated',sourceDurationSeconds:0.5,tempo:1,outputStartSeconds:start,outputEndSeconds:start+0.5,trailingPaddingSeconds:3.5,
        })));
        assert.deepEqual(saved.material_metadata.timeline,saved.metadata.timeline,'frame and estimated speech timing persist on both records');
        assert.deepEqual(saved.metadata.timeline.map((item: any) => item.boundaryFrames), [manifest, manifest], 'raw provenance remains separate from rendered assembly report');
        assert.equal(providerRequests, 0); assert.equal(speechCalls, 1, 'identical shot speech is synthesized once and reused');
        assert.deepEqual(await snapshot(id), before, 'local assembly verification preserves all paid checkpoints');
        await child.test('database cancellation stops local rendering without publishing or changing paid checkpoints', async stopTest => {
          const stoppedId = await task(); await seed(stoppedId, 1); await seed(stoppedId, 2);
          await query('UPDATE generation_tasks SET product_id=$2,video_id=$3 WHERE id=$1', [stoppedId, productId, videoId]);
          const checkpoints = await snapshot(stoppedId), objectCount = objects.size;
          const assetCount = (await query('SELECT count(*) AS n FROM assets WHERE workspace_id=$1', [workspaceId]))!.rows[0].n;
          const spawn = childProcess.spawn;
          let stoppedPid: number | undefined, cancellation: Promise<unknown> | undefined;
          stopTest.mock.method(childProcess, 'spawn', (binary: string, args: readonly string[], options: object) => {
            if (binary === (process.env.FFMPEG_PATH || 'ffmpeg') && args.includes('segment-0.mp4')) {
              const processFixture = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
              stoppedPid = processFixture.pid;
              cancellation = query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1 AND workspace_id=$2", [stoppedId, workspaceId]);
              return processFixture;
            }
            return spawn(binary, args, options);
          });
          syncBuiltinESMExports();
          try {
            await assert.rejects(() => worker(stoppedId, { images: [{ bytes: image, mimeType: 'image/png' }], source: { videoId, assetId: first.assetId },
              speech: { configId: 'fixture', baseUrl: 'http://127.0.0.1:' + (speechServer.address() as { port: number }).port, apiKey: 'fixture', speechModel: 'fixture', voice: 'fixture' } }), /任务已停止/);
            await cancellation;
            assert.ok(stoppedPid);
            assert.throws(() => process.kill(stoppedPid!, 0), { code: 'ESRCH' });
            const stopped = (await query('SELECT status,output_asset_id FROM generation_tasks WHERE id=$1', [stoppedId]))!.rows[0];
            assert.equal(stopped.status, 'cancelled'); assert.equal(stopped.output_asset_id, null);
            assert.deepEqual(await snapshot(stoppedId), checkpoints);
            const cached=(await query("SELECT object_key,status FROM assets WHERE workspace_id=$1 AND metadata->>'kind'='ai-original-speech' AND metadata->>'generationTaskId'=$2",[workspaceId,stoppedId]))!.rows;
            assert.equal(cached.length,1);assert.equal(cached[0].status,'ready');assert.ok(objects.has(cached[0].object_key));
            assert.equal(objects.size, objectCount+1, 'only the already-paid preflight audio remains after cancellation, never final media');
            assert.equal(Number((await query('SELECT count(*) AS n FROM assets WHERE workspace_id=$1', [workspaceId]))!.rows[0].n), Number(assetCount)+1);
            assert.equal(providerRequests, 0); assert.equal(speechCalls, 2, 'preflight audio is reused for identical shots; cancellation stops further work');
          } finally {
            stopTest.mock.restoreAll(); syncBuiltinESMExports();
          }
        });
      } finally {
        speechServer.closeAllConnections(); await new Promise<void>(resolve => speechServer.close(() => resolve()));
      }
    });
    await t.test('each reuse rechecks bytes after preflight to catch intervening changes', async () => {
      const id = await task(), saved = await seed(id, 2);
      await check(id);
      objects.set(saved.key, Buffer.concat([clip, Buffer.from('changed-after-preflight')]));
      await assert.rejects(() => originalShot({ workspaceId, taskId: id, variantIndex: 1, shot: plans[0].shots[1], brief, config,
        reference: Buffer.from('fixture'), onProgress: async () => undefined }), { code: 'VIDEO_SHOT_CONTENT_CHANGED' });
      assert.equal(providerRequests, 0);
    });
    assert.equal(providerRequests, 0, 'no paid provider was called in this suite');
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await restore();
  }
});
