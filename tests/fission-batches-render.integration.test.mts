import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { dispatchFissionBatches } from '../apps/server/src/modules/fission-batches.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('two references produce three distinct five-second videos and resume only the failed output',{
  skip:!process.env.DATABASE_URL,timeout:180000,
},async()=>{
  const dispose=await billingTestDatabase(),redis=process.env.REDIS_URL;delete process.env.REDIS_URL;
  const storage=getObjectStorage(),saved={inspectObject:storage.inspectObject,putObject:storage.putObject,readObject:storage.readObject,headObject:storage.headObject,isConfigured:storage.isConfigured,ensureBucket:storage.ensureBucket,deleteObject:storage.deleteObject};
  const objects=new Map<string,Buffer>();
  storage.isConfigured=()=>true;storage.headObject=async()=>true;
  storage.inspectObject=async(_bucket,key)=>objects.has(key)?{byteSize:objects.get(key)!.length,mimeType:key.endsWith('.png')?'image/png':'video/mp4'}:null;
  storage.ensureBucket=async()=>'fixture';
  storage.deleteObject=async(_bucket,key)=>{objects.delete(key);return true;};
  storage.putObject=async p=>{const bytes=Buffer.from(p.body);objects.set(p.objectKey,bytes);return{bucket:'fixture',objectKey:p.objectKey,byteSize:bytes.length};};
  storage.readObject=async(_b,key)=>{const bytes=objects.get(key);if(!bytes)throw new Error('Missing fixture '+key);return bytes;};
  const ffmpeg=(args:string[])=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error',...args],{maxBuffer:8*1024*1024,windowsHide:true,timeout:20000});
  const fixtureDir=mkdtempSync(join(tmpdir(),'batch-render-'));
  ffmpeg(['-f','lavfi','-i','color=c=green:s=64x64:r=24:d=5','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=5','-c:a','aac','-ac','2','-c:v','libx264','-pix_fmt','yuv420p',join(fixtureDir,'clip.mp4')]);
  const video=readFileSync(join(fixtureDir,'clip.mp4'));
  const image=ffmpeg(['-f','lavfi','-i','color=c=white:s=64x64','-frames:v','1','-f','image2pipe','-vcodec','png','pipe:1']);
  const wav=ffmpeg(['-f','lavfi','-i','sine=frequency=440:duration=0.7','-ar','24000','-f','wav','pipe:1']);
  let chats=0,creates=0,failLast=true,rejectSubmissions=true,handlerError:unknown;
  const mock=createServer(async(req,res)=>{
    try{
      const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));const raw=Buffer.concat(chunks).toString();
      if(req.url==='/v1/chat/completions'){
        const body=JSON.parse(raw);
        if(JSON.stringify(body).includes('fission-fact-audit')){res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({approved:true,issues:[],warnings:[],contentReview:{requiredFit:true,actionFeasible:true,narrativeComplete:true,readable:true,planConsistent:true}})}}]}));return;}
        chats++;const out={title:'Desk scene '+chats,creativeConcept:'An original product scene '+chats,adaptationNotes:'New scene with confirmed facts',publishCopy:'Product copy '+chats,adaptation:{strategyVersion:1,sourceDurationSeconds:5,targetDurationSeconds:5,coreObjective:'Present capacity',selectedFactIds:[1],retainedMethods:['demonstration'],omittedMethods:[{method:'hookPattern',reason:'time-budget'},{method:'pacing',reason:'time-budget'},{method:'conversion',reason:'time-budget'}],actionOutline:[{shotIndex:1,action:'Rotate cup'}]},
          shots:[{index:1,durationSeconds:5,visual:'A novel desk scene '+chats,videoPrompt:'A white cup rotates in a novel studio '+chats,voiceover:'桌边水杯'+chats,sellingPoint:'容量500ml',factIds:[1]}]};
        res.end(JSON.stringify({id:'chat-'+chats,choices:[{message:{content:JSON.stringify(out)}}]}));return;
      }
      if(req.url==='/v1/sub2api/videos/pricing'){res.end(JSON.stringify({...JSON.parse(raw),pricing_version:'mock-v1',billing_mode:'per_second',unit_price:'0.01',currency:'USD',amount:'0.05',quote_token:'mock-quote',expires_at:new Date(Date.now()+60000).toISOString()}));return;}
      if(req.url==='/v1/audio/speech'){res.setHeader('content-type','audio/wav');res.end(wav);return;}
      if(req.url==='/v1/videos'&&req.method==='POST'){
        creates++;assert.match(raw,/name="seconds"\r\n\r\n5/);
        if(rejectSubmissions){res.statusCode=403;res.end('Fixture submission denied');return;}
        res.end(JSON.stringify({id:'scene-'+creates,status:'completed',seconds:'5'}));return;
      }
      if(req.url?.endsWith('/content')){
        if(req.url.includes('scene-5')&&failLast){res.statusCode=403;res.end('Fixture content denied');return;}
        res.setHeader('content-type','video/mp4');res.end(video);return;
      }
      res.end(JSON.stringify({id:req.url?.split('/').at(-1),status:'completed',seconds:'5'}));
    }catch(e){handlerError=e;res.statusCode=500;res.end('Fixture failure');}
  });
  await new Promise<void>(r=>mock.listen(0,'127.0.0.1',r));
  const baseUrl='http://127.0.0.1:'+(mock.address() as any).port;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=(input,init)=>{const url=new URL(String(input));assert.ok(['127.0.0.1','ai.longdaoec.com'].includes(url.hostname),'Live provider calls are forbidden');return originalFetch(url.hostname==='ai.longdaoec.com'?baseUrl+url.pathname:input,init);};
  const app=buildApp();app.log.level='silent';
  const org=randomUUID(),workspace=randomUUID(),user=randomUUID(),product=randomUUID(),picture=randomUUID();
  const sourceIds=[randomUUID(),randomUUID()],assetIds=[randomUUID(),randomUUID()];
  let token='';
  const call=async(method:'GET'|'POST'|'PATCH'|'PUT',url:string,payload?:unknown)=>{
    const r=await app.inject({method,url,headers:{authorization:'Bearer '+token},...(payload?{payload}:{})});assert.equal(r.statusCode,200,r.body);return r.json().data;
  };
  try{
    await withTransaction(async c=>{
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Batch media fixture']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspace,org,'Batch media fixture']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[user,user+'@test.invalid','Batch render user']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,workspace]);
      await c.query('INSERT INTO user_access_policies(user_id,can_generate_video) VALUES($1,true)',[user]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')",[org,user]);
      await c.query("INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)",[org]);
      for(const [capability,model] of [['storyboard','fixture-model'],['video_generation','seedance-2.0-mini']]){
        const config=randomUUID();
        await c.query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret,key_suffix,enabled) VALUES($1,$2,$3,$4,$5::jsonb,'test',true)",[config,org,capability,model,JSON.stringify(encryptSecret('mock-only-key'))]);
        await c.query('INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,$2,$3)',[org,capability,config]);
        await c.query('INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret) SELECT id,1,model,secret FROM enterprise_ai_configs WHERE id=$1',[config]);
      }
      const brief={name:'白色水杯',facts:['容量500ml'],appearance:'White cylinder cup',prohibitedClaims:'',imageAssetIds:[picture],revision:randomUUID()};
      await c.query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)',[product,workspace,'Fixture cup',JSON.stringify({fissionProductBrief:brief})]);
      objects.set('product.png',image);
      await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','product.png','image','image/png',$3,'ready')",[picture,workspace,image.length]);
      for(let i=0;i<2;i++){
        objects.set('source-'+i,video);
        await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'video','video/mp4',$4,'ready')",[assetIds[i],workspace,'source-'+i,video.length]);
        await c.query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)',[sourceIds[i],workspace,product,assetIds[i],'Reference '+i]);
      }
    });
    token=(await createSession(user,workspace)).token;
    let batch=await call('POST','/api/v1/fission-batches',{sourceIds,requestKey:randomUUID()});const path='/api/v1/fission-batches/'+batch.id;
    for(const item of batch.items)await call('PUT',path+'/items/'+item.id+'/product-brief',{name:'白色水杯',facts:['容量500ml'],appearance:'White cylinder cup',prohibitedClaims:'',imageAssetIds:[picture],expectedRevision:null});
    batch=await call('GET',path);
    batch=await call('PATCH',path+'/items/'+batch.items[1].id,{revision:batch.items[1].revision,count:2});
    // Speech analysis is a persisted local fixture; actual storyboard and output generation use real workers below.
    for(let i=0;i<2;i++){
      const id=randomUUID(),revision=randomUUID(),version=randomUUID();
      const transcript={model:'fixture',segments:[{start:0,end:1,text:'这是原参考视频介绍'}]};
      const evidence={videoId:sourceIds[i],inputAssetId:assetIds[i],durationSeconds:5,audioAnalyzed:true,transcript,asrTranscript:transcript,transcriptReviewRequired:true};
      const method={hookPattern:'Question',pacing:'Fast',demonstration:'Details',conversion:'Specifications',reusableTechniques:['Close ups'],avoidCopying:['Original creator']};
      await query("INSERT INTO generation_tasks(id,workspace_id,product_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,$4,'frame-analysis','succeeded',$5,jsonb_build_object('workflowVersion',2),$6)",[id,workspace,product,sourceIds[i],randomUUID(),user]);
      await query('INSERT INTO generation_versions(id,workspace_id,task_id,version,parameters) VALUES($1,$2,$3,1,$4::jsonb)',[version,workspace,id,JSON.stringify({analysisEvidence:evidence,aiStructuredOutput:{creativeMethod:method,scene:'Reference image',shots:[{visual:'Original red room'}]}})]);
      await query('INSERT INTO fission_transcript_reviews(id,workspace_id,analysis_task_id,analysis_version_id,transcript,confirmed_by) VALUES($1,$2,$3,$4,$5::jsonb,$6)',[revision,workspace,id,version,JSON.stringify(transcript),user]);
      await query("INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,revision,dispatched) VALUES($1,$2,$3,$4,'transcript',1,true)",[id,batch.id,batch.items[i].id,workspace]);
    }
    const drain=async()=>{
      for(let n=0;n<8;n++){
        const jobs=await dispatchFissionBatches();if(!jobs.length)break;
        for(const id of jobs){const task=(await query('SELECT task_type FROM generation_tasks WHERE id=$1',[id]))!.rows[0];await processGenerationJob({data:{taskId:id,workspaceId:workspace,jobType:task.task_type},log:async()=>undefined,updateProgress:async()=>undefined} as never);}
      }
      if(handlerError)throw handlerError;
      return call('GET',path);
    };
    const board=await call('POST',path+'/plan',{stage:'create',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(board.specs.length,2,JSON.stringify(board.skipped));
    await call('POST',path+'/commit',{operationId:board.operationId});batch=await drain();
    assert.equal(chats,3,JSON.stringify(batch.items.map((i:any)=>({readiness:i.readiness,tasks:i.tasks}))));assert.ok(batch.items.every((i:any)=>i.storyboardToken),JSON.stringify(batch.items.map((i:any)=>i.tasks)));
    await query("UPDATE products SET metadata=jsonb_set(metadata,'{fissionProductBrief,revision}',to_jsonb($2::text)) WHERE id=$1",[product,randomUUID()]);
    batch=await call('GET',path);assert.ok(batch.items.every((i:any)=>i.storyboardToken),'shared catalog edits cannot invalidate personal task confirmations');
    const changed=batch.items[0];
    await call('PUT',path+'/items/'+changed.id+'/product-brief',{...changed.draft.productBrief,expectedRevision:changed.draft.productBrief.revision});
    batch=await call('GET',path);assert.ok(!batch.items[0].storyboardToken);assert.ok(batch.items[1].storyboardToken,'editing one item must not invalidate another item');
    const other=batch.items[1];
    await call('PUT',path+'/items/'+other.id+'/product-brief',{...other.draft.productBrief,expectedRevision:other.draft.productBrief.revision});
    batch=await call('GET',path);assert.ok(batch.items.every((i:any)=>!i.storyboardToken));
    const refreshed=await call('POST',path+'/plan',{stage:'create',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(refreshed.specs.length,2);
    await call('POST',path+'/commit',{operationId:refreshed.operationId});batch=await drain();
    assert.equal(chats,6);assert.ok(batch.items.every((i:any)=>i.storyboardToken),'revised facts create fresh valid scripts, not stale appends');
    for(const i of batch.items)batch=await call('POST',path+'/confirm-storyboard',{itemId:i.id,token:i.storyboardToken});
    const generate=await call('POST',path+'/plan',{stage:'generate',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});assert.equal(generate.total,2);
    await call('POST',path+'/commit',{operationId:generate.operationId});batch=await drain();
    assert.equal(batch.completed,0);assert.equal(creates,2);assert.equal(batch.items.flatMap((i:any)=>i.tasks.filter((t:any)=>t.stage==='generate')).length,2);
    const failures=batch.items.flatMap((i:any)=>i.tasks.filter((t:any)=>t.stage==='generate'));
    assert.ok(failures.every((t:any)=>t.status==='failed'&&t.errorCode==='VIDEO_PROVIDER_HTTP_ERROR'));
    assert.equal((await query('SELECT id FROM fission_original_shots WHERE task_id=ANY($1::uuid[])',[failures.map((t:any)=>t.id)]))!.rowCount,0,'explicit rejections do not leave ambiguous submission markers');
    const empty=await call('POST',path+'/plan',{stage:'generate',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(empty.specs.length,0);assert.ok(empty.skipped.every((s:any)=>s.reason.includes('重试失败项')));
    assert.equal((await app.inject({method:'POST',url:path+'/commit',headers:{authorization:'Bearer '+token},payload:{operationId:empty.operationId}})).statusCode,409);
    // Reproduce old releases: a definite rejection left an empty shot marker.
    const legacy=failures[0].id,uncertain=failures[1].id;
    for(const id of [legacy,uncertain])await query(`INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash) VALUES($1,$2,1,1,'fixture-old-rejected')`,[workspace,id]);
    await query("UPDATE generation_tasks SET error_code='VIDEO_SUBMISSION_UNCERTAIN' WHERE id=$1",[uncertain]);
    const protectedPlan=await call('POST',path+'/plan',{stage:'retry',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(protectedPlan.specs.length,1);assert.ok(protectedPlan.skipped.some((s:any)=>s.reason.includes('已阻止重复提交')));
    assert.equal(creates,2,'uncertain submissions must never be sent to the provider again');
    assert.equal((await query('SELECT id FROM fission_original_shots WHERE task_id=$1',[uncertain]))!.rowCount,1,'uncertain submission evidence remains intact');
    assert.equal((await query('SELECT id FROM fission_original_shots WHERE task_id=$1',[legacy]))!.rowCount,1,'planning must not delete evidence');
    await query('DELETE FROM fission_original_shots WHERE task_id=$1',[uncertain]);
    await query("UPDATE generation_tasks SET error_code='VIDEO_PROVIDER_HTTP_ERROR' WHERE id=$1",[uncertain]);
    rejectSubmissions=false;
    const rejectedRetry=await call('POST',path+'/plan',{stage:'retry',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(rejectedRetry.specs.length,2,JSON.stringify(rejectedRetry.skipped));
    await call('POST',path+'/commit',{operationId:rejectedRetry.operationId});
    assert.equal((await query('SELECT id FROM fission_original_shots WHERE task_id=$1',[legacy]))!.rowCount,0,'confirmed retry recovers the historical rejection');
    batch=await drain();
    assert.equal(batch.completed,1,JSON.stringify(batch.items.map((i:any)=>i.tasks)));assert.equal(creates,5);
    const billingState=async()=> (await query(
      `SELECT count(*)::int AS confirmations FROM subscription_task_confirmations c
       JOIN fission_batch_tasks bt ON bt.task_id=c.task_id WHERE bt.batch_id=$1 AND bt.stage='generate'`,[batch.id]))!.rows[0];
    assert.deepEqual(await billingState(),{confirmations:2},'subscription confirmation is reused independently of output completion');
    failLast=false;
    const retry=await call('POST',path+'/plan',{stage:'retry',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});assert.equal(retry.specs.length,1);
    await call('POST',path+'/commit',{operationId:retry.operationId});batch=await drain();
    assert.equal(batch.completed,3);assert.equal(batch.status,'completed');assert.equal(creates,5,'successful clips and saved provider jobs must never be resubmitted');assert.equal(chats,6,'resuming outputs must not regenerate scripts');
    const outputs=(await query("SELECT a.id AS asset_id,a.duration_seconds,v.metadata FROM video_materials v JOIN assets a ON a.id=v.asset_id WHERE v.workspace_id=$1 AND v.metadata->>'generationTaskId' IS NOT NULL",[workspace]))!.rows;
    assert.equal(outputs.length,3);assert.ok(outputs.every(v=>Math.abs(Number(v.duration_seconds)-5)<0.15));
    assert.ok(outputs.every(v=>v.metadata.mediaValidation?.status==='passed'&&v.metadata.mediaValidation?.version===1&&v.metadata.artifactRole==='final'));
    const library=await call('GET','/api/v1/resource-center/items?category=ai-video');
    assert.equal(library.total,3,'real final outputs are automatically indexed after persistence');
    assert.deepEqual(new Set(library.items.map((i:any)=>i.assetId)),new Set(outputs.map(i=>i.asset_id)));
    assert.ok(library.items.every((i:any)=>i.status==='ready' && i.sources.length===1 && i.sources[0].type==='generation'));
    assert.deepEqual((await call('GET','/api/v1/resource-center/summary')).categories,{image:0,video:0,'ai-video':3},'internal clips and reference assets are not archived as user uploads');
    assert.deepEqual(await billingState(),{confirmations:2},'download recovery must not create another subscription confirmation');
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,0);
    assert.equal((await query(
      "SELECT COALESCE(sum(l.consumed_delta),0)::int AS credits FROM billing_ledger l JOIN fission_batch_tasks bt ON bt.task_id=l.task_id WHERE bt.batch_id=$1 AND bt.stage='generate'",[batch.id]))!.rows[0].credits,0);
    assert.ok([...objects.keys()].every(key=>!key.includes('/generation-preflight/')),'storage probes must clean up their fixture objects');
  }finally{
    globalThis.fetch=originalFetch;await app.close();mock.closeAllConnections();await new Promise<void>(r=>mock.close(()=>r()));Object.assign(storage,saved);await dispose();rmSync(fixtureDir,{recursive:true,force:true});
    if(redis===undefined)delete process.env.REDIS_URL;else process.env.REDIS_URL=redis;
  }
});
