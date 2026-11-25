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
import { extractOriginalBoundaryFrames } from '../apps/server/src/infrastructure/original-boundary-frames.ts';
import { originalTransitionMode } from '../apps/server/src/infrastructure/original-continuation.ts';
import { originalShot, originalShotIdentity } from '../apps/server/src/modules/original-shot-service.ts';
import { preflightOriginalShots } from '../apps/server/src/modules/original-shot-recovery.ts';
import { videoConfig } from '../apps/server/src/modules/fission-original.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { persistGenerationOutputs } from '../apps/server/src/workers/generation.ts';

test('tail reference binds real decoded predecessor frames without resubmitting paid segments', { skip: !process.env.DATABASE_URL, timeout: 180000 }, async t => {
  const dispose = await billingTestDatabase();
  const storage = getObjectStorage(), objects = new Map<string, Buffer>();
  let failWrite = false, writes = 0, gets = 0;
  t.mock.method(storage, 'putObject', async (r: { objectKey: string; body: Buffer }) => {
    if (failWrite && r.objectKey.endsWith('.mp4')) throw new Error('fixture-storage-unavailable');
    writes++; objects.set(r.objectKey, Buffer.from(r.body));
    return { bucket: 'fixture', objectKey: r.objectKey, byteSize: r.body.length };
  });
  t.mock.method(storage, 'readObject', async (_bucket: string, key: string) => {
    const bytes = objects.get(key); if (!bytes) throw new Error('fixture-missing'); return Buffer.from(bytes);
  });
  const clip = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=s=64x64:r=10:d=4',
    '-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'], { windowsHide: true, timeout: 30000 });
  const boundaries = await extractOriginalBoundaryFrames(clip, 4);
  const product = boundaries.firstFrame;
  assert.notDeepEqual(product, boundaries.lastFrame);
  const uploads: { image: Buffer; prompt: string }[] = [];
  let gatewayFailure: unknown;
  const server = createServer(async (req, res) => {
    try {
      if (req.url === '/v1/sub2api/videos/pricing') {
        req.resume(); res.end(JSON.stringify({ pricing_version: 'fixture-pricing' })); return;
      }
      if (req.method === 'POST') {
        assert.equal(req.headers['x-video-operation'], 'image-to-video');
        assert.equal(req.headers['x-video-pricing-version'], 'fixture-pricing');
        const saved = (await query(`SELECT s.continuation_binding AS binding,p.asset_id AS predecessor
          FROM fission_original_shots s LEFT JOIN fission_original_shots p
          ON p.task_id=s.task_id AND p.variant_index=s.variant_index AND p.shot_index=s.shot_index-1
          WHERE s.id=$1`, [req.headers['idempotency-key']]))!.rows[0];
        assert.ok(saved?.binding, 'persist dependency identity before any paid submission');
        if (saved.binding.predecessor) assert.equal(saved.predecessor, saved.binding.predecessor.assetId, 'predecessor must be saved before successor submission');
        const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': req.headers['content-type']! } }).formData();
        assert.equal(form.get('model'), 'seedance-2.0-mini');
        assert.equal(form.get('resolution'), '720p');
        assert.equal(form.get('aspect_ratio'), '9:16');
        assert.equal(form.get('seconds'), '4');
        assert.equal((form.get('input_reference') as File).type, 'image/png');
        uploads.push({ image: Buffer.from(await (form.get('input_reference') as File).arrayBuffer()), prompt: String(form.get('prompt')) });
        res.end(JSON.stringify({ id:'fixture-paid-'+uploads.length, status:'completed', seconds:4 }));
      } else {
        gets++;
        res.end(req.url?.endsWith('/content') ? clip : JSON.stringify({ id:req.url!.split('/')[3], status:'completed', seconds:4 }));
      }
    } catch (error) { gatewayFailure = error; res.writeHead(500); res.end(String(error)); }
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) => {
    const target = new URL(url);
    if (target.origin === 'https://ai.longdaoec.com') return realFetch('http://127.0.0.1:' + (server.address() as {port:number}).port + target.pathname, options);
    assert.equal(target.hostname, '127.0.0.1', 'fixture forbids external network access');
    return realFetch(url, options);
  });
  try {
    const organizationId=randomUUID(),workspaceId=randomUUID(),configId=randomUUID(),userId=randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[organizationId,'Continuation fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspaceId,organizationId,'Continuation fixture']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[userId,userId+'@verification.invalid','Continuation fixture']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[userId,workspaceId]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')",[organizationId,userId]);
    const settings={configId,model:'seedance-2.0-mini',size:'720x1280' as const,durationSeconds:12,transitionMode:'tail-reference' as const,
      baseUrl:'https://ai.longdaoec.com/v1',apiKey:'fixture-secret'};
    const secret=JSON.stringify(encryptSecret(settings.apiKey));
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[organizationId]);
    await query('INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,$3,$4,$5::jsonb)',
      [configId,organizationId,'Continuation fixture',settings.model,secret]);
    await query('INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret) VALUES($1,1,$2,$3::jsonb)',[configId,settings.model,secret]);
    await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_generation',$2)",[organizationId,configId]);
    await query("INSERT INTO workspace_settings(workspace_id,section,values,updated_by) VALUES($1,'api-credentials',$2::jsonb,$3)",
      [workspaceId,JSON.stringify({providers:{fission_video:{publicConfig:settings}}}),userId]);
    const config=await videoConfig(workspaceId,{transitionMode:'tail-reference'});
    const brief={name:'Shirt',facts:['Cotton'],appearance:'White shirt',prohibitedClaims:'',imageAssetIds:[randomUUID()]};
    const imageKey = 'fixture-product.png';objects.set(imageKey,product);
    await query("INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,$3,'fixture',$4,'image','image/png',$5,'ready')",
      [brief.imageAssetIds[0],workspaceId,storage.storageProvider,imageKey,product.length]);
    const shots=[1,2,3].map(index=>({index,durationSeconds:4,visual:'White shirt',videoPrompt:'White shirt closeup '+index,voiceover:'Cotton shirt',sellingPoint:'Cotton',factIds:[1]}));
    const plans=[{title:'Shirt',creativeConcept:'New scene',adaptationNotes:'Original',publishCopy:'Cotton',shots}];
    const task=async()=>{const id=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by) VALUES($1,$2,'product-video','running',$3,$4)",[id,workspaceId,randomUUID(),userId]);return id;};
    const input=(taskId:string,index:number,variantIndex=1)=>({workspaceId,taskId,variantIndex,shot:shots[index-1],brief,config,reference:product,onProgress:async()=>undefined});
    const check=(taskId:string)=>preflightOriginalShots({workspaceId,taskId,plans,brief,config});
    const snapshot=async(taskId:string)=>(await query('SELECT to_jsonb(s) AS row FROM fission_original_shots s WHERE task_id=$1 ORDER BY variant_index,shot_index',[taskId]))!.rows;
    const asset=async(id:string)=>(await query<{key:string;metadata:any}>('SELECT object_key AS key,metadata FROM assets WHERE id=$1',[id]))!.rows[0];

    await t.test('historical tasks remain cut even when saved workspace selection is tail-reference',async()=>{
      assert.equal((await videoConfig(workspaceId,{})).transitionMode,'cut');
      assert.equal((await videoConfig(workspaceId,{transitionMode:'tail-reference'})).transitionMode,'tail-reference');
      assert.equal(originalTransitionMode(undefined),'cut');
      assert.throws(()=>originalTransitionMode('unknown'));
      const base=originalShotIdentity(input(randomUUID(),1));
      const root=originalShotIdentity({...input(randomUUID(),1),continuation:{version:'tail-reference-v1',mode:'tail-reference',predecessor:null}});
      assert.notEqual(base.hash,root.hash);assert.equal(base.legacyHash,root.legacyHash);
    });
    await t.test('successor cannot start without completed predecessor; variant chains stay isolated',async()=>{
      const id=await task(),before=uploads.length;
      await assert.rejects(()=>originalShot(input(id,2)),{code:'VIDEO_CONTINUATION_DEPENDENCY_CHANGED'});
      assert.deepEqual(await snapshot(id),[]);assert.equal(uploads.length,before);
      await originalShot(input(id,1));
      await assert.rejects(()=>originalShot(input(id,2,2)),{code:'VIDEO_CONTINUATION_DEPENDENCY_CHANGED'});
      assert.equal(uploads.length,before+1);
    });
    const id=await task();
    let first:Awaited<ReturnType<typeof originalShot>>,second:Awaited<ReturnType<typeof originalShot>>;
    await t.test('multipart uploads real tail PNG only after predecessor is stored; hashes persist before paid submit',async()=>{
      const before=uploads.length;
      first=await originalShot(input(id,1));
      second=await originalShot(input(id,2));
      assert.deepEqual(uploads[before].image,product);
      assert.deepEqual(uploads[before+1].image,boundaries.lastFrame);
      assert.match(uploads[before+1].prompt,/actual last decoded frame/);
      const binding=second.continuation!;
      assert.deepEqual(binding.predecessor,{shotIndex:1,assetId:first.generatedAssetId,videoSha256:boundaries.manifest.sourceSha256,tailFrameSha256:boundaries.manifest.last.pngSha256});
      const saved=(await snapshot(id))[1].row;
      assert.deepEqual(saved.continuation_binding,binding);
      assert.equal(saved.plan_hash,originalShotIdentity({...input(id,2),continuation:binding}).hash);
      assert.deepEqual((await asset(second.generatedAssetId)).metadata.continuation,binding);
      const paid=uploads.length,beforeState=await snapshot(id);
      assert.equal((await check(id)).reusableShots,2);
      assert.deepEqual(await snapshot(id),beforeState,'read-only preflight');
      await originalShot(input(id,2));assert.equal(uploads.length,paid,'cached successor never resubmits');
    });
    await t.test('cancel tail extraction before successor checkpoint, then resume without duplicating predecessor',async child=>{
      const before=await snapshot(id),paid=uploads.length;
      const stopped=Object.assign(new Error('fixture task stopped'),{code:'TASK_STOPPED'});
      let extracting=false,pid:number|undefined,directory='';
      const spawn=childProcess.spawn;
      child.mock.method(childProcess,'spawn',(binary:string,args:readonly string[],options:object)=>{
        if(binary===(process.env.FFMPEG_PATH||'ffmpeg')&&args.includes('endpoint-%d.png')) {
          const proc=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],options);
          extracting=true;pid=proc.pid;directory=(options as {cwd:string}).cwd;return proc;
        }
        return spawn(binary,args,options);
      });
      syncBuiltinESMExports();
      try {
        await assert.rejects(()=>originalShot({...input(id,3),onProgress:async()=>{if(extracting)throw stopped;}}),error=>error===stopped);
        assert.ok(pid);assert.throws(()=>process.kill(pid!,0),{code:'ESRCH'});
        await assert.rejects(()=>access(directory),{code:'ENOENT'});
        assert.deepEqual(await snapshot(id),before);assert.equal(uploads.length,paid);
      } finally {child.mock.restoreAll();syncBuiltinESMExports();}
      await originalShot(input(id,3));assert.equal(uploads.length,paid+1);
    });
    await t.test('storage failure retains binding on paid job; recovery only GETs original job',async()=>{
      const other=await task();await originalShot(input(other,1));
      failWrite=true;
      try {await assert.rejects(()=>originalShot(input(other,2)),/fixture-storage-unavailable/);}finally{failWrite=false;}
      const before=await snapshot(other),paid=uploads.length,oldGets=gets;
      assert.equal(before[1].row.asset_id,null);assert.ok(before[1].row.provider_job_id);assert.ok(before[1].row.continuation_binding.predecessor);
      await assert.rejects(()=>originalShot(input(other,3)),{code:'VIDEO_CONTINUATION_DEPENDENCY_CHANGED'});
      assert.deepEqual(await snapshot(other),before);assert.equal(uploads.length,paid,'paid predecessor without saved video must not release successor');
      assert.equal((await check(other)).resumableShots,1);
      const recovered=await originalShot(input(other,2));
      assert.equal(recovered.providerJobId,before[1].row.provider_job_id);assert.equal(uploads.length,paid);assert.ok(gets>oldGets);
      assert.deepEqual(recovered.continuation,before[1].row.continuation_binding);
    });
    await t.test('valid replacement predecessor blocks stale paid downstream, shows range, leaves all checkpoints untouched',async()=>{
      const saved=await asset(first.generatedAssetId),replacement=Buffer.concat([clip,Buffer.from('replacement')]);
      const extracted=await extractOriginalBoundaryFrames(replacement,4);
      objects.set(saved.key,replacement);
      await query("UPDATE assets SET metadata=jsonb_set(metadata,'{boundaryFrames}',$2::jsonb) WHERE id=$1",[first.generatedAssetId,JSON.stringify(extracted.manifest)]);
      const before=await snapshot(id),paid=uploads.length,oldWrites=writes,oldGets=gets;
      await assert.rejects(()=>check(id),(e:any)=>e.code==='VIDEO_CONTINUATION_DEPENDENCY_CHANGED'&&/镜头 2 至 3/.test(e.message)&&/不会自动重做已付费/.test(e.message));
      await assert.rejects(()=>originalShot(input(id,2)),{code:'VIDEO_CONTINUATION_DEPENDENCY_CHANGED'});
      assert.deepEqual(await snapshot(id),before);assert.equal(uploads.length,paid);assert.equal(writes,oldWrites);assert.equal(gets,oldGets);
      objects.set(saved.key,clip);
      await query('UPDATE assets SET metadata=$2::jsonb WHERE id=$1',[first.generatedAssetId,JSON.stringify(saved.metadata)]);
      assert.equal((await check(id)).reusableShots,3);
    });
    await t.test('tail-frame manifest tampering, missing dependency and version change are rejected before paid work',async()=>{
      const saved=await asset(first.generatedAssetId),before=await snapshot(id),paid=uploads.length;
      const altered={...saved.metadata,boundaryFrames:{...saved.metadata.boundaryFrames,last:{...saved.metadata.boundaryFrames.last,pngSha256:'a'.repeat(64)}}};
      await query('UPDATE assets SET metadata=$2::jsonb WHERE id=$1',[first.generatedAssetId,JSON.stringify(altered)]);
      await assert.rejects(()=>check(id),{code:'VIDEO_CONTINUATION_DEPENDENCY_CHANGED'});
      await query('UPDATE assets SET metadata=$2::jsonb WHERE id=$1',[first.generatedAssetId,JSON.stringify(saved.metadata)]);
      await query("UPDATE fission_original_shots SET continuation_binding=jsonb_set(continuation_binding,'{version}','\"future-v2\"') WHERE task_id=$1 AND shot_index=2",[id]);
      await assert.rejects(()=>check(id),{code:'VIDEO_CONTINUATION_DEPENDENCY_CHANGED'});
      await query('UPDATE fission_original_shots SET continuation_binding=$2::jsonb WHERE task_id=$1 AND shot_index=2',[id,JSON.stringify(before[1].row.continuation_binding)]);
      await query('UPDATE fission_original_shots SET asset_id=NULL WHERE task_id=$1 AND shot_index=1',[id]);
      await assert.rejects(()=>check(id),{code:'VIDEO_CONTINUATION_DEPENDENCY_CHANGED'});
      await query('UPDATE fission_original_shots SET asset_id=$2 WHERE task_id=$1 AND shot_index=1',[id,first.generatedAssetId]);
      assert.equal(uploads.length,paid);
      assert.equal(createHash('sha256').update(boundaries.lastFrame).digest('hex'),second.continuation!.predecessor!.tailFrameSha256);
    });
    await t.test('worker generates the chain sequentially and persists provenance on assembled video and material', async child => {
      const current = await task(), productId = randomUUID(), videoId = randomUUID();
      await query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [productId,workspaceId,'Shirt',JSON.stringify({fissionProductBrief:brief})]);
      await query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)', [videoId,workspaceId,productId,first.generatedAssetId,'Source fixture']);
      await query('UPDATE generation_tasks SET product_id=$2,video_id=$3,parameters=$4::jsonb WHERE id=$1', [current,productId,videoId,JSON.stringify({renderMode:'ai-original',durationSeconds:12,transitionMode:'tail-reference'})]);
      child.mock.method(storage,'isConfigured',()=>true);
      child.mock.method(storage,'ensureBucket',async()=>storage.defaultBucket);
      child.mock.method(storage,'deleteObject',async(_bucket:string,key:string)=>objects.delete(key));
      child.mock.method(storage,'inspectObject',async(_bucket:string,key:string)=>objects.has(key)?{byteSize:objects.get(key)!.length}:null);
      const wav = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v','error','-f','lavfi','-i','sine=duration=0.5','-f','wav','pipe:1'], {windowsHide:true});
      let speechCalls = 0;
      const speech = createServer((req,res)=>{speechCalls++;req.resume();res.setHeader('content-type','audio/wav');res.end(wav);});
      await new Promise<void>(resolve=>speech.listen(0,'127.0.0.1',resolve));
      try {
        const worker = (taskId: string) => persistGenerationOutputs({taskId,workspaceId,provider:'fixture',model:config.model,promptVersion:null,
          providerResult:{outputReferences:{structured:plans[0]}},costAmountNumber:null,costCurrency:'CNY',
          original:{brief,evidence:{},images:[{bytes:product,mimeType:'image/png'}],source:{videoId,assetId:first.generatedAssetId},
            speech:{configId:'fixture',baseUrl:'http://127.0.0.1:'+(speech.address() as {port:number}).port,apiKey:'fixture',speechModel:'fixture',voice:'fixture'}}
        } as unknown as Parameters<typeof persistGenerationOutputs>[0]);
        const paid = uploads.length;
        await worker(current);
        assert.equal(speechCalls,1,'identical speech is synthesized once and reused by all three shots');assert.equal(uploads.length,paid+3);
        const checkpoints = await snapshot(current);
        assert.equal(checkpoints.length,3);
        const output = (await query(`SELECT a.metadata,v.metadata AS material FROM generation_tasks t
          JOIN assets a ON a.id=t.output_asset_id JOIN video_materials v ON v.asset_id=a.id WHERE t.id=$1`, [current]))!.rows[0];
        assert.equal(output.metadata.transitionMode,'tail-reference');
        assert.equal(output.metadata.continuity,'not-assessed');
        assert.equal(output.metadata.assemblyIntegrity.frameCount,12*24);
        assert.equal(output.metadata.audioIntegrity.sampleCount,12*48000);
        assert.deepEqual(output.material.timeline,output.metadata.timeline);
        assert.equal(output.material.transitionMode,'tail-reference');
        assert.deepEqual(output.metadata.timeline.map((item:any)=>item.continuation),checkpoints.map(item=>item.row.continuation_binding));
        assert.deepEqual(uploads.slice(paid+1).map(item=>item.image),[boundaries.lastFrame,boundaries.lastFrame]);

        const saved=await asset(first.generatedAssetId),replacement=Buffer.concat([clip,Buffer.from('worker-replacement')]);
        const extracted=await extractOriginalBoundaryFrames(replacement,4);
        objects.set(saved.key,replacement);
        await query("UPDATE assets SET metadata=jsonb_set(metadata,'{boundaryFrames}',$2::jsonb) WHERE id=$1",[first.generatedAssetId,JSON.stringify(extracted.manifest)]);
        await query('UPDATE generation_tasks SET product_id=$2,video_id=$3,parameters=$4::jsonb WHERE id=$1',[id,productId,videoId,JSON.stringify({renderMode:'ai-original',durationSeconds:12,transitionMode:'tail-reference'})]);
        const previous = await snapshot(id),oldPaid=uploads.length;
        try {
          await assert.rejects(()=>worker(id),(error:any)=>error.code==='VIDEO_CONTINUATION_DEPENDENCY_CHANGED'&&/镜头 2 至 3/.test(error.message));
          assert.equal(speechCalls,1,'dependency preflight precedes all new TTS');
          assert.equal(uploads.length,oldPaid,'no automatic paid regeneration');
          assert.deepEqual(await snapshot(id),previous);
        } finally {
          objects.set(saved.key,clip);
          await query('UPDATE assets SET metadata=$2::jsonb WHERE id=$1',[first.generatedAssetId,JSON.stringify(saved.metadata)]);
        }
      } finally {
        speech.closeAllConnections();await new Promise<void>(resolve=>speech.close(()=>resolve()));
      }
    });
    assert.equal(gatewayFailure,undefined);
  } finally {
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await dispose();
  }
});
