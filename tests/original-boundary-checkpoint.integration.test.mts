import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { access } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { originalShot, videoExecutionFingerprint } from '../apps/server/src/modules/original-shot-service.ts';
import type { OriginalBoundaryManifest } from '../apps/server/src/infrastructure/original-boundary-frames.ts';
import { saveGenerationStage } from '../apps/server/src/workers/generation-progress.ts';

test('boundary manifests protect checkpoint reuse and backfill without resubmitting paid jobs', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const restoreDatabase = await billingTestDatabase();
  const storage = getObjectStorage(), objects = new Map<string, Buffer>();
  let failWrite = false, puts = 0;
  t.mock.method(storage, 'putObject', async (request: { objectKey: string; body: Buffer }) => {
    puts++;
    if (failWrite && request.objectKey.endsWith('.mp4')) throw new Error('fixture-storage-full');
    objects.set(request.objectKey, Buffer.from(request.body));
    return { bucket: 'fixture', objectKey: request.objectKey, byteSize: request.body.length };
  });
  t.mock.method(storage, 'readObject', async (_bucket: string, key: string) => {
    const bytes = objects.get(key);
    if (!bytes) throw new Error('fixture-object-missing');
    return Buffer.from(bytes);
  });
  const clip = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=10:d=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'],
  { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
  let creates = 0, gets = 0, invalidDownload = false;
  const server = createServer((req, res) => {
    req.resume();
    if (req.method === 'POST') {
      creates++;
      res.end(JSON.stringify({ id: 'paid-' + creates, status: 'completed', seconds: 4 }));
    } else {
      gets++;
      if (req.url?.endsWith('/content')) res.end(invalidDownload ? Buffer.from('not-a-valid-mp4') : clip);
      else res.end(JSON.stringify({ id: req.url!.split('/')[3], status: 'completed', seconds: 4 }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const organizationId = randomUUID(), workspaceId = randomUUID(), taskId = randomUUID(), userId = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Boundary fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Boundary fixture']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@verification.invalid', 'Boundary fixture']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [userId, workspaceId]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')", [organizationId, userId]);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key) VALUES($1,$2,'product-video','running',$3)", [taskId, workspaceId, randomUUID()]);
    const config = { configId: randomUUID(), model: 'minimax-h3', size: '720x1280' as const, durationSeconds: 4,
      baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port, apiKey: 'fixture-secret' };
    const shot = { index: 1, durationSeconds: 4, visual: 'Shirt', videoPrompt: 'A white shirt', voiceover: 'Shirt', sellingPoint: 'Cotton', factIds: [1] };
    const brief = { name: 'Shirt', facts: ['Cotton'], appearance: 'White shirt', prohibitedClaims: '', imageAssetIds: [randomUUID()] };
    const stages: string[] = [];
    const input = { workspaceId, taskId, variantIndex: 1, shot, brief, config, reference: Buffer.from('fixture-product'),
      onProgress: async () => undefined, onStage: async (stage: string) => { stages.push(stage); } };
    const asset = async (id: string) => (await query<{ objectKey: string; metadata: Record<string, unknown> }>(
      'SELECT object_key AS "objectKey",metadata FROM assets WHERE id=$1 AND workspace_id=$2', [id, workspaceId]))!.rows[0];
    const checkpoint = async (variant: number) => (await query('SELECT plan_hash,provider_job_id,provider_config_fingerprint,asset_id FROM fission_original_shots WHERE task_id=$1 AND variant_index=$2', [taskId, variant]))!.rows[0];

    const first = await originalShot(input);
    const saved = await asset(first.generatedAssetId);
    assert.deepEqual(saved.metadata.boundaryFrames, first.boundaryFrames);
    assert.equal(first.boundaryFrames.frameCount, 40);
    assert.equal(first.boundaryFrames.sourceSha256, createHash('sha256').update(clip).digest('hex'));
    assert.ok(stages.includes('提取真实首尾帧并记录内容指纹'));
    assert.equal(objects.size, 2, 'store one MP4 and one fixed request reference; boundary frames are not duplicated');
    const paidState = await checkpoint(1);
    const counters = { creates, gets, puts };
    const cached = await originalShot(input);
    assert.deepEqual(cached.boundaryFrames, first.boundaryFrames);
    assert.equal(cached.generatedAssetId, first.generatedAssetId);
    assert.deepEqual({ creates, gets, puts }, counters, 'cached verification is local and does not upload again');

    await query("UPDATE assets SET metadata=(metadata-'boundaryFrames')||'{\"unrelated\":\"preserved\"}'::jsonb WHERE id=$1", [first.generatedAssetId]);
    const backfilled = await originalShot(input);
    assert.deepEqual(backfilled.boundaryFrames, first.boundaryFrames);
    assert.equal((await asset(first.generatedAssetId)).metadata.unrelated, 'preserved');
    assert.deepEqual(await checkpoint(1), paidState, 'legacy metadata backfill leaves paid checkpoint identity intact');
    assert.deepEqual({ creates, gets, puts }, counters);

    objects.set(saved.objectKey, Buffer.concat([clip, Buffer.from('replaced')]));
    await assert.rejects(() => originalShot(input), { code: 'VIDEO_SHOT_CONTENT_CHANGED' });
    assert.deepEqual({ creates, gets, puts }, counters);
    objects.set(saved.objectKey, clip);
    await query("UPDATE assets SET metadata=jsonb_set(metadata,'{boundaryFrames,version}','\"future\"') WHERE id=$1", [first.generatedAssetId]);
    await assert.rejects(() => originalShot(input), { code: 'VIDEO_SHOT_BOUNDARY_INVALID' });
    assert.deepEqual({ creates, gets, puts }, counters);
    await query("UPDATE assets SET metadata=jsonb_set(metadata,'{boundaryFrames}',$2::jsonb) WHERE id=$1", [first.generatedAssetId, JSON.stringify(first.boundaryFrames)]);

    failWrite = true;
    await assert.rejects(() => originalShot({ ...input, variantIndex: 2 }), /fixture-storage-full/);
    const failedSave = await checkpoint(2);
    assert.equal(failedSave.provider_job_id, 'paid-2');
    assert.equal(failedSave.asset_id, null);
    assert.equal(creates, 2);
    failWrite = false;
    const recovered = await originalShot({ ...input, variantIndex: 2 });
    assert.equal(creates, 2, 'retry after local storage failure must only GET the paid job');
    assert.equal(recovered.providerJobId, 'paid-2');
    assert.deepEqual(recovered.boundaryFrames, first.boundaryFrames);
    assert.equal((await checkpoint(2)).plan_hash, failedSave.plan_hash);

    const legacyHash = createHash('sha256').update(JSON.stringify({ shot, brief, model: config.model, configId: config.configId, size: config.size })).digest('hex');
    await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,provider_config_fingerprint) VALUES($1,$2,3,1,$3,$4,$5)',
      [workspaceId, taskId, legacyHash, 'legacy-paid', videoExecutionFingerprint(config)]);
    const legacy = await originalShot({ ...input, variantIndex: 3 });
    assert.equal(creates, 2, 'pre-existing legacy provider job must not be resubmitted');
    assert.equal(legacy.providerJobId, 'legacy-paid');
    assert.equal((await asset(legacy.generatedAssetId)).metadata.durationPolicy, 'legacy-rounded');
    assert.equal((await checkpoint(3)).plan_hash, legacyHash);
    assert.equal((legacy.boundaryFrames as OriginalBoundaryManifest).version, 'decoded-endpoints-v1');

    invalidDownload = true;
    await assert.rejects(() => originalShot({ ...input, variantIndex: 4 }), /有效MP4/);
    assert.equal((await checkpoint(4)).provider_job_id, 'paid-3');
    assert.equal((await checkpoint(4)).asset_id, null);
    invalidDownload = false;
    await originalShot({ ...input, variantIndex: 4 });
    assert.equal(creates, 3, 'invalid downloaded bytes retain the paid job for GET-only retry');

    for (const legacy of [false, true]) {
      await t.test(`cancellation during ${legacy ? 'legacy backfill' : 'new paid endpoint extraction'} preserves recoverable checkpoints`, async child => {
        const stoppedTask = randomUUID();
        await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by) VALUES($1,$2,'product-video','running',$3,$4)", [stoppedTask, workspaceId, randomUUID(), userId]);
        const stoppedInput = { ...input, taskId: stoppedTask, onProgress: async () => { await saveGenerationStage(stoppedTask, workspaceId, 'boundary-fixture'); } };
        let existingAsset: string | undefined;
        if (legacy) {
          existingAsset = (await originalShot(stoppedInput)).generatedAssetId;
          await query("UPDATE assets SET metadata=metadata-'boundaryFrames' WHERE id=$1", [existingAsset]);
        }
        const rows = async () => (await query('SELECT plan_hash,provider_job_id,provider_config_fingerprint,asset_id FROM fission_original_shots WHERE task_id=$1', [stoppedTask]))!.rows;
        const before = await rows(), countersBefore = { creates, puts };
        const spawn = childProcess.spawn;
        let pid: number | undefined, directory = '', cancellation: Promise<unknown> | undefined;
        child.mock.method(childProcess, 'spawn', (binary: string, args: readonly string[], options: object) => {
          if (binary === (process.env.FFMPEG_PATH || 'ffmpeg') && args.includes('endpoint-%d.png')) {
            const processFixture = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
            pid = processFixture.pid; directory = (options as { cwd: string }).cwd;
            cancellation = query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1", [stoppedTask]);
            return processFixture;
          }
          return spawn(binary, args, options);
        });
        syncBuiltinESMExports();
        try {
          await assert.rejects(() => originalShot(stoppedInput), (error: any) => /任务已停止/.test(error.message) && error.code !== 'VIDEO_SHOT_BOUNDARY_INVALID');
          await cancellation;
          assert.ok(pid); assert.throws(() => process.kill(pid!, 0), { code: 'ESRCH' });
          await assert.rejects(() => access(directory), { code: 'ENOENT' });
          assert.equal(puts, countersBefore.puts + (legacy ? 0 : 1), 'only the pre-submit request reference may be stored; stopped extraction never uploads a video');
          if (legacy) {
            assert.deepEqual(await rows(), before);
            assert.equal((await asset(existingAsset!)).metadata.boundaryFrames, undefined, 'do not backfill stopped extraction');
          } else {
            const stopped = (await rows())[0];
            assert.ok(stopped.provider_job_id); assert.equal(stopped.asset_id, null);
            assert.equal(creates, countersBefore.creates + 1, 'the already-paid submission is retained');
          }
        } finally {
          child.mock.restoreAll(); syncBuiltinESMExports();
        }
        const paid = (await rows())[0], postCount = creates;
        await query("UPDATE generation_tasks SET status='running' WHERE id=$1", [stoppedTask]);
        const resumed = await originalShot(stoppedInput);
        assert.equal(creates, postCount, 'resume never submits a second paid POST');
        assert.equal(resumed.providerJobId, paid.provider_job_id);
        const after = (await rows())[0];
        for (const key of ['plan_hash', 'provider_job_id', 'provider_config_fingerprint']) assert.equal(after[key], paid[key]);
        assert.deepEqual(resumed.boundaryFrames, first.boundaryFrames);
      });
    }
    for (const readFails of [false, true]) {
      await t.test(`cancelled cached read ${readFails ? 'failure' : 'success'} does not mask cancellation or start backfill`, async child => {
        await query("UPDATE assets SET metadata=metadata-'boundaryFrames' WHERE id=$1", [first.generatedAssetId]);
        const controllerError = Object.assign(new Error('cached task stopped'), { code: 'TASK_STOPPED' });
        let release: (() => void) | undefined, reading = false;
        const before = await checkpoint(1), oldCounts = { creates, gets, puts };
        child.mock.method(storage, 'readObject', async () => {
          reading = true;
          await new Promise<void>(resolve => { release = resolve; });
          if (readFails) throw new Error('storage read failed concurrently');
          return clip;
        });
        try {
          await assert.rejects(() => originalShot({ ...input, onProgress: async () => {
            if (reading) {
              // Release IO only after the polling callback has propagated its abort.
              setTimeout(() => release?.(), 0);
              throw controllerError;
            }
          } }), error => error === controllerError);
          assert.equal((await asset(first.generatedAssetId)).metadata.boundaryFrames, undefined);
          assert.deepEqual(await checkpoint(1), before);
          assert.deepEqual({ creates, gets, puts }, oldCounts);
        } finally { child.mock.restoreAll(); release?.(); }
      });
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await restoreDatabase();
  }
});
