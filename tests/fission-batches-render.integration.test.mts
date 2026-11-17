import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { dispatchFissionBatches } from '../apps/server/src/modules/fission-batches.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('two references produce three distinct five-second videos and resume only the failed output',{
  skip:!process.env.DATABASE_URL,timeout:180000,
},async()=>{
  const dispose=await billingTestDatabase(),redis=process.env.REDIS_URL;delete process.env.REDIS_URL;
  const storage=getObjectStorage(),saved={putObject:storage.putObject,readObject:storage.readObject,headObject:storage.headObject,isConfigured:storage.isConfigured};
  const objects=new Map<string,Buffer>();
  storage.isConfigured=()=>true;storage.headObject=async()=>true;
  storage.putObject=async p=>{const bytes=Buffer.from(p.body);objects.set(p.objectKey,bytes);return{bucket:'fixture',objectKey:p.objectKey,byteSize:bytes.length};};
  storage.readObject=async(_b,key)=>{const bytes=objects.get(key);if(!bytes)throw new Error('Missing fixture '+key);return bytes;};
  const ffmpeg=(args:string[])=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error',...args],{maxBuffer:8*1024*1024,windowsHide:true,timeout:20000});
  const video=ffmpeg(['-f','lavfi','-i','color=c=green:s=64x64:r=24:d=5','-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
  const image=ffmpeg(['-f','lavfi','-i','color=c=white:s=64x64','-frames:v','1','-f','image2pipe','-vcodec','png','pipe:1']);
  const wav=ffmpeg(['-f','lavfi','-i','sine=frequency=440:duration=0.7','-ar','24000','-f','wav','pipe:1']);
  let chats=0,creates=0,failLast=true,rejectSubmissions=true,handlerError:unknown;
  const mock=createServer(async(req,res)=>{
    try{
      const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));const raw=Buffer.concat(chunks).toString();
      if(req.url==='/v1/chat/completions'){
        chats++;const out={title:'Desk scene '+chats,creativeConcept:'An original product scene '+chats,adaptationNotes:'New scene with confirmed facts',publishCopy:'Product copy '+chats,
          shots:[{index:1,durationSeconds:5,visual:'A novel desk scene '+chats,videoPrompt:'A white cup rotates in a novel studio '+chats,voiceover:'桌边水杯'+chats,sellingPoint:'容量500ml',factIds:[1]}]};
        res.end(JSON.stringify({id:'chat-'+chats,choices:[{message:{content:JSON.stringify(out)}}]}));return;
      }
      if(req.url==='/v1/audio/speech'){res.setHeader('content-type','audio/wav');res.end(wav);return;}
      if(req.url==='/v1/videos'&&req.method==='POST'){
        creates++;assert.match(raw,/name="seconds"\r\n\r\n5/);
        if(rejectSubmissions){res.statusCode=403;res.end('Fixture submission denied');return;}
        res.end(JSON.stringify({id:'scene-'+creates,status:'completed',seconds:'5'}));return;
      }
      if(req.url?.endsWith('/content')){
        if(req.url.includes('scene-6')&&failLast){res.statusCode=403;res.end('Fixture content denied');return;}
        res.setHeader('content-type','video/mp4');res.end(video);return;
      }
      res.end(JSON.stringify({id:req.url?.split('/').at(-1),status:'completed',seconds:'5'}));
    }catch(e){handlerError=e;res.statusCode=500;res.end('Fixture failure');}
  });
  await new Promise<void>(r=>mock.listen(0,'127.0.0.1',r));
  const baseUrl='http://127.0.0.1:'+(mock.address() as any).port;
  const app=buildApp();app.log.level='silent';
  const org=randomUUID(),workspace=randomUUID(),user=randomUUID(),product=randomUUID(),picture=randomUUID();
  const sourceIds=[randomUUID(),randomUUID()],assetIds=[randomUUID(),randomUUID()];
  let token='';
  const call=async(method:'GET'|'POST'|'PATCH',url:string,payload?:unknown)=>{
    const r=await app.inject({method,url,headers:{authorization:'Bearer '+token},...(payload?{payload}:{})});assert.equal(r.statusCode,200,r.body);return r.json().data;
  };
  try{
    await withTransaction(async c=>{
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Batch media fixture']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspace,org,'Batch media fixture']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[user,user+'@test.invalid','Batch render user']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,workspace]);
      for(const capability of ['storyboard','speech','video_generation'])await c.query('INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,voice,enabled) VALUES($1,$2,$3,$4,$5,true)',[capability,baseUrl,'local-fixture-key',capability==='video_generation'?'minimax-h3':'fixture-model','fixture-voice']);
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
    batch=await call('PATCH',path+'/items/'+batch.items[1].id,{revision:1,count:2});
    // Speech analysis is a persisted local fixture; actual storyboard and output generation use real workers below.
    for(let i=0;i<2;i++){
      const id=randomUUID(),revision=randomUUID(),version=randomUUID();
      const transcript={model:'fixture',segments:[{start:0,end:1,text:'这是原参考视频介绍'}]};
      const evidence={videoId:sourceIds[i],inputAssetId:assetIds[i],durationSeconds:5,audioAnalyzed:true,transcript,asrTranscript:transcript,transcriptReviewRequired:true};
      const method={hookPattern:'Question',pacing:'Fast',demonstration:'Details',conversion:'Specifications',reusableTechniques:['Close ups'],avoidCopying:['Original creator']};
      await query("INSERT INTO generation_tasks(id,workspace_id,product_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,$4,'frame-analysis','succeeded',$5,'{}'::jsonb,$6)",[id,workspace,product,sourceIds[i],randomUUID(),user]);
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
    const board=await call('POST',path+'/plan',{stage:'storyboard',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(board.specs.length,2,JSON.stringify(board.skipped));
    await call('POST',path+'/commit',{operationId:board.operationId});batch=await drain();
    assert.equal(chats,3);assert.ok(batch.items.every((i:any)=>i.storyboardToken),JSON.stringify(batch.items.map((i:any)=>i.tasks)));
    await query("UPDATE products SET metadata=jsonb_set(metadata,'{fissionProductBrief,revision}',to_jsonb($2::text)) WHERE id=$1",[product,randomUUID()]);
    batch=await call('GET',path);assert.ok(batch.items.every((i:any)=>!i.storyboardToken),'changed product facts invalidate both old confirmations');
    const refreshed=await call('POST',path+'/plan',{stage:'storyboard',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(refreshed.specs.length,2);
    await call('POST',path+'/commit',{operationId:refreshed.operationId});batch=await drain();
    assert.equal(chats,6);assert.ok(batch.items.every((i:any)=>i.storyboardToken),'revised facts create fresh valid scripts, not stale appends');
    for(const i of batch.items)batch=await call('POST',path+'/confirm-storyboard',{itemId:i.id,token:i.storyboardToken});
    const generate=await call('POST',path+'/plan',{stage:'generate',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});assert.equal(generate.total,3);
    await call('POST',path+'/commit',{operationId:generate.operationId});batch=await drain();
    assert.equal(batch.completed,0);assert.equal(creates,3);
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
    assert.equal(protectedPlan.specs.length,1);assert.ok(protectedPlan.skipped.some((s:any)=>s.reason.includes('重复付费')));
    assert.equal((await query('SELECT id FROM fission_original_shots WHERE task_id=$1',[legacy]))!.rowCount,1,'planning must not delete evidence');
    await query('DELETE FROM fission_original_shots WHERE task_id=$1',[uncertain]);
    await query("UPDATE generation_tasks SET error_code='VIDEO_PROVIDER_HTTP_ERROR' WHERE id=$1",[uncertain]);
    rejectSubmissions=false;
    const rejectedRetry=await call('POST',path+'/plan',{stage:'retry',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(rejectedRetry.specs.length,3,JSON.stringify(rejectedRetry.skipped));
    await call('POST',path+'/commit',{operationId:rejectedRetry.operationId});
    assert.equal((await query('SELECT id FROM fission_original_shots WHERE task_id=$1',[legacy]))!.rowCount,0,'confirmed retry recovers the historical rejection');
    batch=await drain();
    assert.equal(batch.completed,2,JSON.stringify(batch.items.map((i:any)=>i.tasks)));assert.equal(creates,6);
    assert.equal((await query('SELECT video_generation_used FROM user_access_policies WHERE user_id=$1',[user]))!.rows[0].video_generation_used,2);
    failLast=false;
    const retry=await call('POST',path+'/plan',{stage:'retry',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});assert.equal(retry.specs.length,1);
    await call('POST',path+'/commit',{operationId:retry.operationId});batch=await drain();
    assert.equal(batch.completed,3);assert.equal(batch.status,'completed');assert.equal(creates,6,'successful clips and saved provider jobs must never be resubmitted');assert.equal(chats,6,'resuming outputs must not regenerate scripts');
    const outputs=(await query("SELECT a.duration_seconds,v.metadata FROM video_materials v JOIN assets a ON a.id=v.asset_id WHERE v.workspace_id=$1 AND v.metadata->>'generationTaskId' IS NOT NULL",[workspace]))!.rows;
    assert.equal(outputs.length,3);assert.ok(outputs.every(v=>Math.abs(Number(v.duration_seconds)-5)<0.15));
    assert.equal((await query('SELECT video_generation_used FROM user_access_policies WHERE user_id=$1',[user]))!.rows[0].video_generation_used,3);
  }finally{
    await app.close();mock.closeAllConnections();await new Promise<void>(r=>mock.close(()=>r()));Object.assign(storage,saved);await dispose();
    if(redis===undefined)delete process.env.REDIS_URL;else process.env.REDIS_URL=redis;
  }
});
