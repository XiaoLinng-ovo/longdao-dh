import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { originalShot, videoExecutionFingerprint } from '../apps/server/src/modules/original-shot-service.ts';
import { loadProductFactPack } from '../apps/server/src/modules/product-fact-records.ts';
import { originalShotPromptBody } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { productionVideoSuffix } from '../apps/server/src/infrastructure/original-production.ts';

test('shot checkpoints submit exact five seconds and resume verified legacy-duration jobs without changing their execution config', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async () => {
  const restoreDatabase = await billingTestDatabase();
  const workspaceId = randomUUID(), organizationId = randomUUID(), taskId = randomUUID();
  const storage = getObjectStorage();
  const clips = new Map([5, 8].map(seconds => [seconds, execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=24:d=' + seconds,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'], { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 })]));
  const jobs = new Map<string, number>([['legacy-paid', 8]]);
  let creates = 0, wrongMedia = false;
  let handlerError: unknown;
  const submittedSeconds: string[] = [];
  const submittedPrompts: Record<string, unknown>[] = [];
  const rawPrompts: string[] = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'POST') {
        creates++;
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const form = await new Request('http://fixture', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
        const seconds = String(form.get('seconds'));
        submittedSeconds.push(seconds);
        rawPrompts.push(String(form.get('prompt')));
        submittedPrompts.push(originalShotPromptBody(String(form.get('prompt'))));
        const id = 'exact-' + creates;
        jobs.set(id, Number(seconds));
        res.end(JSON.stringify({ id, status: 'completed', seconds }));
      } else {
        req.resume();
        const id = req.url!.split('/')[3];
        const seconds = jobs.get(id)!;
        if (req.url!.endsWith('/content')) res.end(clips.get(wrongMedia ? 8 : seconds));
        else res.end(JSON.stringify({ id, status: 'completed', seconds }));
      }
    } catch (error) { handlerError = error; res.statusCode = 500; res.end('fixture failure'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Duration fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Duration fixture']);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key) VALUES($1,$2,'product-video','running',$3)", [taskId, workspaceId, randomUUID()]);
    await storage.ensureBucket();
    const shot = { index: 1, durationSeconds: 5, visual: 'A white cup', videoPrompt: 'A cup on a desk', camera: 'Slow push toward the cup', transition: 'Match the product position at the next cut', voiceover: 'A cup', sellingPoint: '500ml', factIds: [1] };
    const brief = { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: [randomUUID()] };
    const config = { configId: randomUUID(), model: 'minimax-h3', size: '720x1280' as const, durationSeconds: 5,
      baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port, apiKey: 'fixture-secret' };
    const input = { workspaceId, taskId, variantIndex: 1, shot, brief, config, reference: Buffer.from('fixture-product-image'), onProgress: async () => undefined };
    const first = await originalShot(input);
    assert.equal(first.generatedSeconds, 5);
    assert.deepEqual(submittedSeconds, ['5']);
    assert.equal(submittedPrompts[0].scene, shot.videoPrompt);
    assert.equal(submittedPrompts[0].visual, shot.visual);
    assert.equal(submittedPrompts[0].camera, shot.camera);
    assert.equal(submittedPrompts[0].transition, shot.transition);
    assert.match(String(submittedPrompts[0].instruction), /does not prohibit a new model wearing that same product/);
    assert.equal((await originalShot(input)).generatedAssetId, first.generatedAssetId);
    assert.equal(creates, 1, 'cached exact shot must not be submitted again');
    const metadata = (await query<{ metadata: Record<string, unknown> }>('SELECT metadata FROM assets WHERE id=$1', [first.generatedAssetId]))!.rows[0].metadata;
    assert.equal(metadata.requestedSeconds, 5);
    assert.equal(metadata.durationPolicy, 'exact-v1');

    const legacyHash = createHash('sha256').update(JSON.stringify({ shot, brief, model: config.model, configId: config.configId, size: config.size })).digest('hex');
    await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,provider_config_fingerprint) VALUES($1,$2,2,1,$3,$4,$5)', [workspaceId, taskId, legacyHash, 'legacy-paid', videoExecutionFingerprint(config)]);
    const legacy = await originalShot({ ...input, variantIndex: 2 });
    assert.equal(legacy.providerJobId, 'legacy-paid');
    assert.equal(legacy.generatedSeconds, 8);
    assert.equal((await originalShot({ ...input, variantIndex: 2 })).generatedAssetId, legacy.generatedAssetId);
    assert.equal(creates, 1, 'old paid eight-second job resumes and caches without a new POST');

    wrongMedia = true;
    await assert.rejects(() => originalShot({ ...input, variantIndex: 3 }), /请求 5 秒，实际 8 秒/);
    const state = (await query<{ provider_job_id: string; asset_id: string | null }>('SELECT provider_job_id,asset_id FROM fission_original_shots WHERE task_id=$1 AND variant_index=3', [taskId]))!.rows[0];
    assert.ok(state.provider_job_id);
    assert.equal(state.asset_id, null, 'wrong-length media is not cached as a ready shot');
    await assert.rejects(() => originalShot({ ...input, variantIndex: 3 }), /请求 5 秒，实际 8 秒/);
    assert.equal(creates, 2, 'retry reads the saved job instead of paying for another shot');
    assert.deepEqual(submittedSeconds, ['5', '5']);
    assert.equal(handlerError, undefined);

    wrongMedia=false;
    const productId=randomUUID(),factId=randomUUID();
    await query("INSERT INTO products(id,workspace_id,title,status) VALUES($1,$2,'Cup','active')",[productId,workspaceId]);
    await query("INSERT INTO product_fact_records(id,workspace_id,product_id,attribute,value,unit,fact_text,source_kind,source_ref,observed_at,valid_from,status) VALUES($1,$2,$3,'capacity','500','ml','500ml','catalog','fixture','2026-11-01','2026-11-01','verified')",[factId,workspaceId,productId]);
    const snapshotBrief={...brief,revision:'fixture-confirmed'};
    const pack=await loadProductFactPack(workspaceId,productId,snapshotBrief);
    await query('UPDATE generation_tasks SET product_id=$2,parameters=$3::jsonb,input_snapshot=$4::jsonb WHERE id=$1',[taskId,productId,JSON.stringify({productFactPackFingerprint:pack.fingerprint}),JSON.stringify({brief:snapshotBrief,productFactPack:pack})]);
    const protectedShot=await originalShot({...input,variantIndex:4});
    assert.equal(creates,3,'current facts allow one new shot');
    await query("UPDATE product_fact_records SET status='revoked',revision=2 WHERE id=$1",[factId]);
    assert.equal((await originalShot({...input,variantIndex:4})).generatedAssetId,protectedShot.generatedAssetId,'revocation must not hide a paid cached shot');
    await assert.rejects(()=>originalShot({...input,variantIndex:5}),{code:'PRODUCT_FACT_INSUFFICIENT'});
    assert.equal(creates,3,'revoked facts must block a fresh paid POST');
    await query('UPDATE generation_tasks SET input_snapshot=$2::jsonb WHERE id=$1',[taskId,JSON.stringify({brief:snapshotBrief})]);
    await assert.rejects(()=>originalShot({...input,variantIndex:6}),{code:'PRODUCT_FACT_SNAPSHOT_INVALID'});
    assert.equal(creates,3,'missing new-policy snapshot must not silently downgrade');

    await query("UPDATE generation_tasks SET parameters='{}'::jsonb,input_snapshot=NULL WHERE id=$1",[taskId]);
    const production = validateOriginalPlan({ title:'Cup',creativeConcept:'Open lid',adaptationNotes:'Original',shots:[shot],
      creativeBible:{globalVisualAnchor:'Same desk, left window',environments:[{id:'desk',layout:'Cup centered; keyboard right'}]},
      storyTimeline:{beats:[{id:'open',range:{startSeconds:0,endSeconds:2},environmentId:'desk',visual:shot.visual,action:'Open lid',factIds:[1]},
        {id:'close',range:{startSeconds:2,endSeconds:5},environmentId:'desk',visual:shot.visual,action:'Close lid',factIds:[1]}],
        sellingPointCoverage:[{factId:1,beatIds:['open','close'],demonstrationAction:'Show cup markings',expectedVisibleEvidence:'500ml marking'}]}
    },brief,'',[],5);
    const anchoredInput={...input,variantIndex:7,shot:production.shots[0]};
    const anchored=await originalShot(anchoredInput);
    assert.equal(creates,4,'anchored prompt reaches the provider exactly once');
    assert.ok(rawPrompts.at(-1)!.startsWith('[全局视觉锚点] '));
    assert.ok(rawPrompts.at(-1)!.endsWith(productionVideoSuffix));
    assert.ok(submittedPrompts.at(-1)!.sharedEnvironment);
    assert.equal((await originalShot(anchoredInput)).generatedAssetId,anchored.generatedAssetId);
    assert.equal(creates,4,'anchored cached shot must never resubmit');
  } finally {
    const objects = await query<{ bucket: string; object_key: string }>('SELECT bucket,object_key FROM assets WHERE workspace_id=$1', [workspaceId]);
    for (const object of objects?.rows ?? []) await storage.deleteObject(object.bucket, object.object_key);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await restoreDatabase();
  }
});
