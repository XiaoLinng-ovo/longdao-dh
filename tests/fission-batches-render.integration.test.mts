import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage,S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';
import { dispatchFissionBatches } from '../apps/server/src/modules/fission-batches.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { defaultRecreationOptions } from '../apps/server/src/infrastructure/recreation-options.ts';
import { prepareFissionWorkbenchBrowser } from './helpers/fission-workbench-browser.mts';
import {runFissionIntakeBrowser} from './helpers/fission-intake-browser.mts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { originalShotPromptBody } from '../apps/server/src/infrastructure/original-shot-prompt.ts';

test(process.env.FISSION_INTAKE_BROWSER==='1'?'first MP4 upload at '+(process.env.FISSION_INTAKE_WIDTH??'1440')+'px reaches actual v3 analysis, screened creation and browser confirmation without video submission':'two references produce three distinct five-second videos and resume only the failed output',{
  skip:!process.env.DATABASE_URL,timeout:300000,
},async t=>{
  const dispose=await billingTestDatabase(),redis=process.env.REDIS_URL;delete process.env.REDIS_URL;
  // This fixture covers saved legacy scripts, not reference-adaptation responses.
  const adaptation=process.env.REFERENCE_ADAPTATION_ENABLED;process.env.REFERENCE_ADAPTATION_ENABLED='false';
  const storage=getObjectStorage(),saved={createUploadUrl:storage.createUploadUrl,inspectObject:storage.inspectObject,putObject:storage.putObject,readObject:storage.readObject,openObject:storage.openObject,checkObject:storage.checkObject,headObject:storage.headObject,isConfigured:storage.isConfigured,ensureBucket:storage.ensureBucket,deleteObject:storage.deleteObject};
  const objects=new Map<string,Buffer>();
  storage.checkObject=async(_bucket,key)=>objects.has(key);
  storage.openObject=async(_bucket,key,range)=>{
    const bytes=objects.get(key);if(!bytes)throw Object.assign(new Error('Missing fixture'),{$metadata:{httpStatusCode:404}});
    if(!range)return {body:Readable.from([bytes]),contentLength:bytes.length,contentRange:undefined};
    const match=/^bytes=(\d*)-(\d*)$/.exec(range);assert.ok(match);
    const start=match[1]?Number(match[1]):Math.max(0,bytes.length-Number(match[2]));
    const end=match[1]&&match[2]?Math.min(Number(match[2]),bytes.length-1):bytes.length-1;
    if(start>=bytes.length||end<start)throw Object.assign(new Error('Invalid fixture range'),{$metadata:{httpStatusCode:416}});
    return {body:Readable.from([bytes.subarray(start,end+1)]),contentLength:end-start+1,contentRange:'bytes '+start+'-'+end+'/'+bytes.length};
  };
  let rejectNextFinal=false;
  storage.isConfigured=()=>true;storage.headObject=async()=>true;
  storage.inspectObject=async(_bucket,key)=>objects.has(key)?{byteSize:objects.get(key)!.length,mimeType:key.endsWith('.png')?'image/png':'video/mp4'}:null;
  storage.ensureBucket=async()=>'fixture';
  storage.deleteObject=async(_bucket,key)=>{objects.delete(key);return true;};
  storage.putObject=async p=>{if(rejectNextFinal&&p.objectKey.startsWith('generated/')){rejectNextFinal=false;throw new Error('Fixture final-publication failure');}const bytes=Buffer.from(p.body);objects.set(p.objectKey,bytes);return{bucket:'fixture',objectKey:p.objectKey,byteSize:bytes.length};};
  storage.readObject=async(_b,key)=>{const bytes=objects.get(key);if(!bytes)throw new Error('Missing fixture '+key);return bytes;};
  const ffmpeg=(args:string[])=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error',...args],{maxBuffer:8*1024*1024,windowsHide:true,timeout:20000});
  const fixtureDir=mkdtempSync(join(tmpdir(),'batch-render-'));
  ffmpeg(['-f','lavfi','-i','color=c=green:s=64x64:r=24:d=5','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=5','-c:a','aac','-ac','2','-c:v','libx264','-pix_fmt','yuv420p',join(fixtureDir,'clip.mp4')]);
  const video=readFileSync(join(fixtureDir,'clip.mp4'));
  const image=ffmpeg(['-f','lavfi','-i','color=c=white:s=64x64','-frames:v','1','-f','image2pipe','-vcodec','png','pipe:1']);
  const wav=ffmpeg(['-f','lavfi','-i','sine=frequency=440:duration=0.7','-ar','24000','-f','wav','pipe:1']);
  let chats=0,creates=0,failLast=true,rejectSubmissions=true,handlerError:unknown;
  let v3Mode=false,screenings=0,outputReviews=0;const compilerPrompts:Record<string,unknown>[]=[];
  let intakeAsr=0,intakeVision=0,intakeProofread=0;
  const mock=createServer(async(req,res)=>{
    try{
      const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));const raw=Buffer.concat(chunks).toString();
      if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'rapidocr-zh',capability:'subtitle-ocr'}]}));return;}
      if(req.url==='/v1/audio/transcriptions'){intakeAsr++;res.end(JSON.stringify({segments:[{start:.2,end:3.5,text:'这个水杯容量五百毫升'}]}));return;}
      if(req.url==='/v1/video/subtitles'){res.end(JSON.stringify({duration:5,model:'rapidocr-zh',segments:[],coverage:{version:1,complete:true,processedSeconds:5,sampleInterval:.5,sampleCount:10,region:'lower-40-93-percent'}}));return;}
      if(req.url==='/v1/chat/completions'){
        const body=JSON.parse(raw);
        if(body.model==='intake-proofread'){intakeProofread++;res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({corrections:[],issues:[]})}}]}));return;}
        if(body.model==='intake-vision'){
          intakeVision++;const fusion=JSON.stringify(body.messages).includes('reference-narrative-fusion');
          const content=fusion?{version:1,summary:'原音介绍容量，画面为绿色测试夹具',stages:[{title:'规格展示',description:'口播承接画面，采样外保持未知',start:0,end:5,evidenceRefs:['window-1']}],creativeMethod:{hookPattern:'提问',pacing:'自然展示',demonstration:'实物',conversion:'了解规格',reusableTechniques:['特写'],avoidCopying:['原台词']},limitations:['模拟响应不是实际语义质量证明']}:
            {scene:'Green fixture scene',shots:[{sourceStartSeconds:0,sourceEndSeconds:5,visual:'Green test fixture',voiceover:'这个水杯容量五百毫升',sellingPoint:'原作者规格主张',visualObservations:Object.fromEntries(['camera','action','performance','observedSubtitle'].map(key=>[key,{status:'uncertain',description:'Synthetic frames do not establish this dimension',evidenceTimestamps:[]}]))}],creativeMethod:{hookPattern:'Question',pacing:'Sampled only',demonstration:'Product detail',conversion:'Specifications',reusableTechniques:['Close up'],avoidCopying:['Original setting']}};
          res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(content)}}]}));return;
        }
        if(JSON.stringify(body).includes('"purpose":"output-quality-review"')||JSON.stringify(body).includes('output-quality-review')) {
          outputReviews++;
          const user=body.messages.find((message:any)=>message.role==='user');
          const request=JSON.parse(Array.isArray(user.content)?user.content[0].text:user.content);
          const review={version:1,shots:request.expectedShots.map((shot:any)=>({shotIndex:shot.index,checks:Object.fromEntries(['productIdentity','action','camera','geometry','captions','pace'].map(key=>[key,
            {status:key==='pace'?'uncertain':'passed',reason:'Mock-only candidate observation, not a real quality evaluation',evidenceFrameIds:request.frames.filter((frame:any)=>frame.shotIndex===shot.index).map((frame:any)=>frame.id)}]))}))};
          assert.equal(user.content.filter((part:any)=>part.type==='image_url').length,request.frames.length+1);
          res.end(JSON.stringify({id:'mock-quality-review-'+outputReviews,choices:[{message:{content:JSON.stringify(review)}}]}));return;
        }
        if(JSON.stringify(body).includes('fission-fact-audit')){res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({approved:true,issues:[],warnings:[],contentReview:{requiredFit:true,actionFeasible:true,narrativeComplete:true,readable:true,planConsistent:true},...(v3Mode?{creativeReview:Object.fromEntries(['hook','benefitConnection','demonstration','spokenNaturalness','rhythm','platformFit','distinctness'].map(key=>[key,{passed:true,reason:'模拟具体展示审核',evidence:['容量500ml']}]))}:{})})}}]}));return;}
        if(v3Mode&&JSON.stringify(body).includes('先给三个')) {
          if(process.env.FISSION_INTAKE_BROWSER==='1'){
            const context=JSON.stringify(body.messages);assert.ok(context.includes('这个水杯容量五百毫升'),'creation must receive actual recovered source transcript');assert.ok(context.includes('Green fixture scene')||context.includes('原音介绍容量'),'creation must receive source understanding');
          }
          screenings++;res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({concepts:[1,2,3].map(i=>({angle:'角度'+i,hook:'开头'+i,demonstration:'观察实物'+i,payoff:'了解容量'+i,factIds:[1],scores:{hook:4,evidence:5,naturalness:4,feasibility:5,distinctness:4}}))})}}]}));return;
        }
        chats++;const out={title:'Desk scene '+chats,creativeConcept:'An original product scene '+chats,adaptationNotes:'New scene with confirmed facts',publishCopy:'Product copy '+chats,adaptation:{strategyVersion:1,sourceDurationSeconds:5,targetDurationSeconds:5,coreObjective:'Present capacity',selectedFactIds:[1],retainedMethods:['demonstration'],omittedMethods:[{method:'hookPattern',reason:'time-budget'},{method:'pacing',reason:'time-budget'},{method:'conversion',reason:'time-budget'}],actionOutline:[{shotIndex:1,action:'Rotate cup'}]},
          shots:[{index:1,durationSeconds:5,visual:'A novel desk scene '+chats,videoPrompt:'A white cup rotates in a novel studio '+chats,voiceover:'桌边水杯'+chats,sellingPoint:'容量500ml',factIds:[1]}]};
        Object.assign(out, originalProductionExample(out.shots, { name: 'Cup', appearance: 'White cup', facts: ['容量500ml'], imageAssetIds: [], prohibitedClaims: '' }));
        if(v3Mode)Object.assign(out.shots[0],{shotPlan:{version:1,purpose:'展示容量',durationSeconds:5,subject:'白色杯子',setting:'明亮桌面',productEvidenceRefs:[1],openingState:'杯子居中',
          actionBeats:[{start:0,end:3,action:'拿起杯子展示刻度',endState:'刻度朝向观众'},{start:3,end:5,action:'推进特写展示杯口',endState:'杯口细节清晰'}],cameraPlan:{framing:'close-up',movement:'push-in',speed:'fast',target:'杯子刻度'},endingState:'杯子稳定',
          performance:'无人物出镜',voiceover:'桌边水杯'+chats,delivery:{emotion:'自然',emphasis:['水杯'],pauseAfter:[]},soundDesign:{music:'',effects:[]},editPlan:{transition:'cut',caption:'桌边水杯'+chats},continuityGroup:'杯子1'}});
        res.end(JSON.stringify({id:'chat-'+chats,choices:[{message:{content:JSON.stringify(out)}}]}));return;
      }
      if(req.url==='/v1/sub2api/videos/pricing'){res.end(JSON.stringify({...JSON.parse(raw),pricing_version:'mock-v1',billing_mode:'per_second',unit_price:'0.01',currency:'USD',amount:'0.05',quote_token:'mock-quote',expires_at:new Date(Date.now()+60000).toISOString()}));return;}
      if(req.url==='/v1/audio/speech'){res.setHeader('content-type','audio/wav');res.end(wav);return;}
      if(req.url==='/v1/videos'&&req.method==='POST'){
        creates++;assert.match(raw,/name="seconds"\r\n\r\n5/);
        if(v3Mode){const form=await new Request('http://fixture',{method:'POST',headers:{'content-type':req.headers['content-type']!},body:Buffer.concat(chunks)}).formData();compilerPrompts.push(originalShotPromptBody(String(form.get('prompt'))));}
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
  const app=buildApp();app.log.level='error';
  const org=randomUUID(),workspace=randomUUID(),user=randomUUID(),product=randomUUID(),picture=randomUUID();
  const sourceIds=[randomUUID(),randomUUID()],assetIds=[randomUUID(),randomUUID()];
  let token='';
  const call=async(method:'GET'|'POST'|'PATCH'|'PUT',url:string,payload?:unknown)=>{
    const r=await app.inject({method,url,headers:{authorization:'Bearer '+token},...(payload?{payload}:{})});assert.equal(r.statusCode,200,r.body);return r.json().data;
  };
  try{
    const recoverInBrowser=process.env.FISSION_WORKBENCH_BROWSER==='1'||process.env.FISSION_INTAKE_BROWSER==='1'?await prepareFissionWorkbenchBrowser(app):undefined;
    await withTransaction(async c=>{
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Batch media fixture']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspace,org,'Batch media fixture']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[user,user+'@test.invalid','Batch render user']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,workspace]);
      await c.query('INSERT INTO user_access_policies(user_id,can_generate_video) VALUES($1,true)',[user]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')",[org,user]);
      await c.query("INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)",[org]);
      for(const [capability,model] of [['storyboard','fixture-model'],['video_analysis','fixture-reviewer'],['video_generation','seedance-2.0-mini']]){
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
    if(process.env.FISSION_INTAKE_BROWSER==='1'){
      v3Mode=true;
      await query('INSERT INTO reference_analysis_rollouts(workspace_id,enabled,percentage) VALUES($1,true,100)',[workspace]);
      for(const [capability,model] of [['transcription','intake-asr'],['transcript_proofread','intake-proofread']]){
        await query('INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,enabled) VALUES($1,$2,$3,$4,true)',[capability,baseUrl+'/v1','fixture',model]);
      }
      const proofread=randomUUID();
      await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret,key_suffix,enabled) VALUES($1,$2,'Intake proofread','intake-proofread',$3::jsonb,'test',true)",[proofread,org,JSON.stringify(encryptSecret('mock-only-key'))]);
      await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'transcript_proofread',$2)",[org,proofread]);
      await query("UPDATE enterprise_ai_configs SET model='intake-vision' WHERE id=(SELECT config_id FROM enterprise_ai_bindings WHERE organization_id=$1 AND capability='video_analysis')",[org]);
      app.addContentTypeParser('video/mp4',{parseAs:'buffer'},(_request,body,done)=>done(null,body));
      app.put<{Params:{key:string}}>('/__fixture/upload/:key',async(request,reply)=>{assert.ok(Buffer.isBuffer(request.body));objects.set(request.params.key,request.body);return reply.code(200).send();});
      storage.createUploadUrl=async request=>({url:'http://127.0.0.1:'+String((app.server.address() as any).port)+'/__fixture/upload/'+encodeURIComponent(request.objectKey),expiresAt:new Date(Date.now()+60000).toISOString(),provider:storage.storageProvider,bucket:storage.defaultBucket,objectKey:request.objectKey});
      for(const method of Object.keys(saved))t.mock.method(S3CompatibleStorage.prototype,method,(...args:unknown[])=>(storage as any)[method](...args));
      const source=await runFissionIntakeBrowser(app,{token,productId:product,video,image,viewportWidth:Number(process.env.FISSION_INTAKE_WIDTH??1440),drain:async()=>{
        for(let n=0;n<10;n++){
          const jobs=await dispatchFissionBatches();if(!jobs.length)break;
          for(const id of jobs){const task=(await query('SELECT task_type FROM generation_tasks WHERE id=$1',[id]))!.rows[0];await processGenerationJob({data:{taskId:id,workspaceId:workspace,jobType:task.task_type},log:async()=>undefined,updateProgress:async()=>undefined} as never);}
        }
        if(handlerError)throw handlerError;
      }});
      const tasks=(await query('SELECT task_type,status,error_code,error_message,parameters,provider_result FROM generation_tasks WHERE workspace_id=$1 AND video_id=$2 ORDER BY created_at',[workspace,source]))!.rows;
      assert.ok(tasks.some(task=>task.task_type==='frame-analysis'&&task.status==='succeeded'),JSON.stringify(tasks));
      assert.ok(tasks.some(task=>task.task_type==='storyboard'&&task.status==='succeeded'),JSON.stringify(tasks));
      assert.ok(intakeAsr>0&&intakeVision>0&&intakeProofread>0);assert.equal(screenings,1);assert.equal(creates,0);
      assert.ok(tasks.filter(task=>task.task_type==='frame-analysis').every(task=>task.parameters.analysisPipelineVersion===3));
      const analysis=tasks.find(task=>task.task_type==='frame-analysis');
      assert.equal(analysis?.provider_result.metadata.referenceQuality.status,'passed');
      assert.equal(analysis?.provider_result.metadata.analysisEvidence.durationSeconds,5);
      assert.equal(analysis?.provider_result.outputReferences.structured.narrativeUnderstanding.version,1);
      const journal=(await query("SELECT r.stage,r.status FROM generation_creative_requests r JOIN generation_tasks t ON t.id=r.task_id AND t.workspace_id=r.workspace_id WHERE t.workspace_id=$1 AND t.video_id=$2 ORDER BY r.stage",[workspace,source]))!.rows;
      assert.deepEqual(journal,[{stage:'audit',status:'succeeded'},{stage:'concept',status:'succeeded'},{stage:'script',status:'succeeded'}]);
      return;
    }
    let batch=await call('POST','/api/v1/fission-batches',{sourceIds,requestKey:randomUUID()});let path='/api/v1/fission-batches/'+batch.id;
    for(const item of batch.items)await call('PUT',path+'/items/'+item.id+'/product-brief',{name:'白色水杯',facts:['容量500ml'],appearance:'White cylinder cup',prohibitedClaims:'',imageAssetIds:[picture],expectedRevision:null});
    batch=await call('GET',path);
    batch=await call('PATCH',path+'/items/'+batch.items[1].id,{revision:batch.items[1].revision,count:2});
    // Speech analysis is a persisted local fixture; actual storyboard and output generation use real workers below.
    for(let i=0;i<2;i++){
      const id=randomUUID(),revision=randomUUID(),version=randomUUID();
      const transcript={model:'fixture',segments:[{start:0,end:1,text:'这是原参考视频介绍'}]};
      const evidence={videoId:sourceIds[i],inputAssetId:assetIds[i],durationSeconds:5,analysisBasis:'video-frames',frames:[{assetId:assetIds[i],timeSeconds:1}],audioAnalyzed:true,transcript,asrTranscript:transcript,transcriptProofread:{status:'completed',issues:[]},transcriptReviewRequired:true};
      const method={hookPattern:'Question',pacing:'Fast',demonstration:'Details',conversion:'Specifications',reusableTechniques:['Close ups'],avoidCopying:['Original creator']};
      await query("INSERT INTO generation_tasks(id,workspace_id,product_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,$4,'frame-analysis','succeeded',$5,jsonb_build_object('workflowVersion',2),$6)",[id,workspace,product,sourceIds[i],randomUUID(),user]);
      await query('INSERT INTO generation_versions(id,workspace_id,task_id,version,parameters) VALUES($1,$2,$3,1,$4::jsonb)',[version,workspace,id,JSON.stringify({analysisEvidence:evidence,aiStructuredOutput:{creativeMethod:method,scene:'Reference image',shots:[{visual:'Original red room',sourceStartSeconds:0,sourceEndSeconds:5}]}})]);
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
    await t.test('incomplete reused analysis permits creation and is carried into the real worker below', async () => {
      const saved=(await query(`SELECT gv.id,gv.parameters FROM generation_versions gv JOIN fission_batch_tasks bt ON bt.task_id=gv.task_id
        WHERE bt.item_id=$1 AND bt.stage='transcript' ORDER BY gv.version DESC LIMIT 1`,[batch.items[0].id]))!.rows[0];
      const incomplete={...saved.parameters,analysisEvidence:{...saved.parameters.analysisEvidence,audioAnalyzed:false},
        aiStructuredOutput:{scene:'Only a partial scene observation is available'}};
      await query('UPDATE generation_versions SET parameters=$2::jsonb WHERE id=$1',[saved.id,JSON.stringify(incomplete)]);
      const allowed=await call('POST',path+'/plan',{stage:'create',itemIds:[batch.items[0].id],requestKey:randomUUID()});
      assert.equal(allowed.specs.length,1,JSON.stringify(allowed.skipped));
      assert.equal(chats,0);assert.equal(creates,0,'planning must not invoke a paid provider');
    });
    const board=await call('POST',path+'/plan',{stage:'create',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(board.specs.length,2,JSON.stringify(board.skipped));
    await call('POST',path+'/commit',{operationId:board.operationId});batch=await drain();
    const referenceWarning=(await query(
      "SELECT g.provider_result->'metadata'->'referenceQuality' AS quality FROM generation_tasks g JOIN fission_batch_tasks bt ON bt.task_id=g.id WHERE bt.item_id=$1 AND bt.stage='storyboard' ORDER BY g.created_at DESC LIMIT 1",
      [batch.items[0].id]))!.rows[0].quality;
    assert.equal(referenceWarning.status,'warning');assert.equal(referenceWarning.generationAllowed,true);
    for(const code of ['REFERENCE_AUDIO_INCOMPLETE','REFERENCE_UNDERSTANDING_INCOMPLETE','REFERENCE_TIMELINE_INCOMPLETE'])assert.ok(referenceWarning.issues.includes(code),code);
    assert.equal(chats,3,JSON.stringify(batch.items.map((i:any)=>({readiness:i.readiness,tasks:i.tasks}))));assert.ok(batch.items.every((i:any)=>i.storyboardToken),JSON.stringify(batch.items.map((i:any)=>i.tasks)));
    await query("UPDATE products SET metadata=jsonb_set(metadata,'{fissionProductBrief,revision}',to_jsonb($2::text)) WHERE id=$1",[product,randomUUID()]);
    batch=await call('GET',path);assert.ok(batch.items.every((i:any)=>i.storyboardToken),'shared catalog edits cannot invalidate personal task confirmations');
    const changed=batch.items[0];
    await call('PUT',path+'/items/'+changed.id+'/product-brief',{...changed.draft.productBrief,expectedRevision:changed.draft.productBrief.revision});
    batch=await call('GET',path);assert.ok(!batch.items[0].storyboardToken);assert.ok(batch.items[1].storyboardToken,'editing one item must not invalidate another item');
    const other=batch.items[1];
    await call('PUT',path+'/items/'+other.id+'/product-brief',{...other.draft.productBrief,expectedRevision:other.draft.productBrief.revision});
    batch=await call('GET',path);assert.ok(batch.items.every((i:any)=>!i.storyboardToken));
    const userRequirements=['防臭、舒适、透气、不掉跟','穿着舒适，手部演示后展示上身'];
    batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{requiredFacts:userRequirements}});
    await query("UPDATE generation_tasks SET status='failed',error_code='FISSION_REQUIRED_FACT_MISSING',error_message='legacy exact match failure' WHERE id=(SELECT task_id FROM fission_batch_tasks WHERE item_id=$1 AND stage='storyboard' ORDER BY revision DESC LIMIT 1)",[batch.items[0].id]);
    const refreshed=await call('POST',path+'/plan',{stage:'create',itemIds:batch.items.map((i:any)=>i.id),requestKey:randomUUID()});
    assert.equal(refreshed.specs.length,2);
    await call('POST',path+'/commit',{operationId:refreshed.operationId});batch=await drain();
    assert.equal(chats,6);assert.ok(batch.items.every((i:any)=>i.storyboardToken),'revised facts create fresh valid scripts, not stale appends');
    assert.deepEqual(batch.items[0].draft.requiredFacts,userRequirements);
    await t.test('saved visual edits cannot execute stale beats and explicit beat edits resolve the draft without provider calls',async()=>{
      const item=batch.items[0],output=structuredClone(item.draft.storyboardOutput),initialCreates=creates,initialChats=chats;
      const plan=output.variants?.[0]??output;plan.shots[0].visual='Close the cup lid';
      batch=await call('PATCH',path+'/items/'+item.id,{revision:item.revision,draft:{storyboardOutput:output}});
      assert.equal(batch.items[0].storyboardToken,null);assert.match(batch.items[0].readiness,/同步编辑/);
      assert.equal(batch.items[0].draft.storyboardOutput.variants?.[0]?.shots[0].visual??batch.items[0].draft.storyboardOutput.shots[0].visual,'Close the cup lid');
      const stale=await app.inject({method:'PATCH',url:path+'/items/'+item.id,headers:{authorization:'Bearer '+token},payload:{revision:item.revision,draft:{storyboardOutput:output}}});
      assert.equal(stale.statusCode,409);assert.equal(stale.json().error.code,'FISSION_DRAFT_CONFLICT');
      const draft=structuredClone(batch.items[0].draft.storyboardOutput),edited=draft.variants?.[0]??draft;
      Object.assign(edited.storyTimeline.beats[0],{visual:'Close the cup lid',action:'Close the cup lid',endingState:'Cup lid closed'});
      batch=await call('PATCH',path+'/items/'+item.id,{revision:batch.items[0].revision,draft:{storyboardOutput:draft}});
      assert.ok(batch.items[0].storyboardToken,batch.items[0].readiness);assert.equal(batch.items[0].storyboardConfirmed,false);
      const stored=batch.items[0].draft.storyboardOutput.variants?.[0]??batch.items[0].draft.storyboardOutput;
      assert.equal(stored.storyTimeline.beats[0].action,'Close the cup lid');
      assert.equal(stored.shots[0].durationSeconds,5);assert.equal(creates,initialCreates);assert.equal(chats,initialChats);
    });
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
    assert.equal(batch.status,'partial','one delivered output must remain usable when sibling outputs fail');
    assert.ok(batch.items.some((item:any)=>item.state==='partial'||item.state==='completed'||item.status==='partial'||item.status==='completed'));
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
    const legacyMaterial=(await query('SELECT id FROM video_materials WHERE asset_id=$1',[outputs[0].asset_id]))!.rows[0];
    const legacyMedia=await app.inject({method:'GET',url:'/api/v1/video-materials/'+legacyMaterial.id+'/media',headers:{authorization:'Bearer '+token,range:'bytes=0-15'}});
    assert.equal(legacyMedia.statusCode,206,legacyMedia.body);assert.equal(legacyMedia.rawPayload.length,16);
    assert.equal(legacyMedia.headers['content-type'],'video/mp4');assert.equal(legacyMedia.headers['cache-control'],'private, no-store');
    assert.deepEqual((await call('GET','/api/v1/resource-center/summary')).categories,{image:0,video:0,'ai-video':3},'internal clips and reference assets are not archived as user uploads');
    assert.deepEqual(await billingState(),{confirmations:2},'download recovery must not create another subscription confirmation');
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,0);
    assert.equal((await query(
      "SELECT COALESCE(sum(l.consumed_delta),0)::int AS credits FROM billing_ledger l JOIN fission_batch_tasks bt ON bt.task_id=l.task_id WHERE bt.batch_id=$1 AND bt.stage='generate'",[batch.id]))!.rows[0].credits,0);
    assert.ok([...objects.keys()].every(key=>!key.includes('/generation-preflight/')),'storage probes must clean up their fixture objects');
    await t.test('new rollout carries fact provenance, screened concepts and structured director execution through the actual batch worker',async()=>{
      v3Mode=true;
      await query('INSERT INTO reference_analysis_rollouts(workspace_id,enabled,percentage) VALUES($1,true,100)',[workspace]);
      await query('INSERT INTO quality_resilience_rollouts(workspace_id,enabled,percentage,updated_by) VALUES($1,true,100,$2)',[workspace,user]);
      const prior=(await query("SELECT gt.id,gv.parameters FROM generation_tasks gt JOIN generation_versions gv ON gv.task_id=gt.id WHERE gt.workspace_id=$1 AND gt.task_type='frame-analysis' AND gt.video_id=$2 ORDER BY gt.created_at LIMIT 1",[workspace,sourceIds[0]]))!.rows[0];
      batch=await call('POST','/api/v1/fission-batches',{sourceIds:[sourceIds[0]],requestKey:randomUUID()});path='/api/v1/fission-batches/'+batch.id;
      await call('PUT',path+'/items/'+batch.items[0].id+'/product-brief',{name:'白色水杯',facts:['容量500ml'],appearance:'White cylinder cup',prohibitedClaims:'',imageAssetIds:[picture],expectedRevision:null});
      await query("INSERT INTO product_fact_records(workspace_id,product_id,sku_key,attribute,value,unit,fact_text,source_kind,source_ref,observed_at,valid_from,status) VALUES($1,$2,'white-500','capacity','500','ml','容量500ml','catalog','fixture','2026-11-01','2026-11-01','verified')",[workspace,product]);
      batch=await call('GET',path);
      batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{productSkuKey:'white-500',recreationOptions:{...defaultRecreationOptions({durationSeconds:5,size:'720x1280'}),voiceover:false}}});
      const analysis=randomUUID(),version=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,product_id,video_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1,$2,$3,$4,'frame-analysis','succeeded',$5,'{\"workflowVersion\":2}'::jsonb,$6)",[analysis,workspace,product,sourceIds[0],randomUUID(),user]);
      await query('INSERT INTO generation_versions(id,workspace_id,task_id,version,parameters) VALUES($1,$2,$3,1,$4::jsonb)',[version,workspace,analysis,JSON.stringify(prior.parameters)]);
      await query('INSERT INTO fission_transcript_reviews(workspace_id,analysis_task_id,analysis_version_id,transcript,confirmed_by) VALUES($1,$2,$3,$4::jsonb,$5)',[workspace,analysis,version,JSON.stringify(prior.parameters.analysisEvidence.transcript),user]);
      await query("INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,revision,dispatched) VALUES($1,$2,$3,$4,'transcript',1,true)",[analysis,batch.id,batch.items[0].id,workspace]);
      const create=await call('POST',path+'/plan',{stage:'create',itemIds:[batch.items[0].id],requestKey:randomUUID()});assert.equal(create.specs.length,1,JSON.stringify(create.skipped));
      await call('POST',path+'/commit',{operationId:create.operationId});batch=await drain();
      assert.equal(screenings,1,JSON.stringify(batch.items[0].tasks));assert.ok(batch.items[0].storyboardToken,JSON.stringify(batch.items[0].tasks));
      const creativeRequests=(await query("SELECT r.stage,r.status FROM generation_creative_requests r JOIN fission_batch_tasks bt ON bt.task_id=r.task_id WHERE bt.batch_id=$1 ORDER BY r.stage",[batch.id]))!.rows;
      assert.deepEqual(creativeRequests,[{stage:'audit',status:'succeeded'},{stage:'concept',status:'succeeded'},{stage:'script',status:'succeeded'}]);
      batch=await call('POST',path+'/confirm-storyboard',{itemId:batch.items[0].id,token:batch.items[0].storyboardToken});
      const generate=await call('POST',path+'/plan',{stage:'generate',itemIds:[batch.items[0].id],requestKey:randomUUID()});assert.equal(generate.specs.length,1,JSON.stringify(generate.skipped));
      assert.equal(generate.specs[0].body.parameters.outputQualityPolicy.maxReviewCalls,1);
      rejectNextFinal=true;
      await call('POST',path+'/commit',{operationId:generate.operationId});batch=await drain();
      assert.equal(batch.completed,0,'publication fixture must fail after the candidate review');assert.equal(outputReviews,1);
      const frozenPolicy=(await query("SELECT gt.input_snapshot->'outputQualityPolicy' AS policy FROM generation_tasks gt JOIN fission_batch_tasks bt ON bt.task_id=gt.id WHERE bt.batch_id=$1 AND bt.stage='generate'",[batch.id]))!.rows[0]?.policy;
      assert.equal(frozenPolicy?.qualityResilienceVersion,2,JSON.stringify(frozenPolicy));
      await query('UPDATE quality_resilience_rollouts SET enabled=false,revision=revision+1 WHERE workspace_id=$1',[workspace]);
      const paidCreates=creates,paidChats=chats;
      if(recoverInBrowser){
        await query("UPDATE memberships SET role='tenant_admin' WHERE user_id=$1 AND workspace_id=$2",[user,workspace]);
        const otherOrg=randomUUID(),otherWorkspace=randomUUID();
        await query("INSERT INTO organizations(id,name) VALUES($1,'Other browser enterprise')",[otherOrg]);
        await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Other browser enterprise')",[otherWorkspace,otherOrg]);
        await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,otherWorkspace]);
        const otherToken=(await createSession(user,otherWorkspace)).token;
        const intake=await call('POST','/api/v1/fission-batches',{sourceIds:[sourceIds[0]],requestKey:randomUUID()});
        await call('PATCH','/api/v1/fission-batches/'+intake.id+'/items/'+intake.items[0].id,{revision:intake.items[0].revision,draft:{productSkuKey:'white-500'}});
        await recoverInBrowser({batchId:batch.id,sourceBatchId:intake.id,token,otherToken,skuKey:'white-500',drain:async()=>{batch=await drain();}});
      }else{
        const resume=await call('POST',path+'/plan',{stage:'retry',itemIds:[batch.items[0].id],requestKey:randomUUID()});assert.equal(resume.specs.length,1,JSON.stringify(resume.skipped));
        await call('POST',path+'/commit',{operationId:resume.operationId});batch=await drain();
      }
      assert.equal(creates,paidCreates,'publication recovery must reuse paid shots and candidate');assert.equal(chats,paidChats);assert.equal(outputReviews,1,'successful review must not be billed twice');
      assert.equal(batch.completed,1,JSON.stringify(batch.items[0].tasks));assert.equal(compilerPrompts.length,1);assert.equal(compilerPrompts[0].executionCompilerVersion,1);
      assert.ok(compilerPrompts[0].executionMappingSha256);assert.equal((compilerPrompts[0].directorPlan as any).cameraPlan.movement,'push-in');
      const generated=(await query("SELECT gt.input_snapshot,gt.parameters FROM generation_tasks gt JOIN fission_batch_tasks bt ON bt.task_id=gt.id WHERE bt.batch_id=$1 AND bt.stage='generate'",[batch.id]))!.rows[0];
      assert.equal(generated.input_snapshot.productFactPack.fingerprint,generated.parameters.productFactPackFingerprint);
      assert.equal(generated.input_snapshot.productFactPack.skuKey,'white-500');assert.equal(generated.parameters.productSkuKey,'white-500');
      assert.equal(generated.parameters.directorPlanVersion,1);
      assert.equal(generated.parameters.outputQualityPolicyVersion,1);assert.equal(generated.input_snapshot.outputQualityPolicy.maxReviewCalls,1);assert.equal(outputReviews,1);
      assert.equal(generated.input_snapshot.outputQualityPolicy.qualityResilienceVersion,2);
      assert.equal(generated.input_snapshot.outputQualityPolicy.qualityResilienceRevision,1,'retry must retain policy captured before rollout shutdown');
      assert.equal(generated.parameters.outputCandidateLifecycleVersion,1);
      const candidate=(await query('SELECT c.* FROM generation_output_candidates c JOIN fission_batch_tasks bt ON bt.task_id=c.task_id WHERE bt.batch_id=$1',[batch.id]))!.rows[0];
      assert.equal(candidate.decision,'qualified-with-warnings');assert.ok(candidate.published_asset_id);
      assert.equal(candidate.report.qualityResilienceVersion,2);assert.equal(candidate.report.issues.find((issue:any)=>issue.dimension==='pace').risk,'W');
      assert.equal((await app.inject({method:'GET',url:'/api/v1/assets/'+candidate.asset_id+'/content',headers:{authorization:'Bearer '+token}})).statusCode,404);
      const privateAlias=randomUUID();
      await query("INSERT INTO video_materials(id,workspace_id,asset_id,title) VALUES($1,$2,$3,'Private candidate alias fixture')",[privateAlias,workspace,candidate.asset_id]);
      assert.equal((await app.inject({method:'GET',url:'/api/v1/video-materials/'+privateAlias+'/media',headers:{authorization:'Bearer '+token}})).statusCode,404,'material alias cannot bypass private candidate delivery gate');
      const finalMaterial=(await query('SELECT id FROM video_materials WHERE workspace_id=$1 AND asset_id=$2',[workspace,candidate.published_asset_id]))!.rows[0];
      const playable=await app.inject({method:'GET',url:'/api/v1/video-materials/'+finalMaterial.id+'/media',headers:{authorization:'Bearer '+token,range:'bytes=0-15'}});
      assert.equal(playable.statusCode,206,playable.body);assert.equal(playable.rawPayload.length,16);
      const delivered=await call('GET','/api/v1/resource-center/items?category=ai-video');
      assert.ok(delivered.items.some((item:any)=>item.assetId===candidate.published_asset_id));assert.ok(!delivered.items.some((item:any)=>item.assetId===candidate.asset_id));
      assert.ok((await query("SELECT 1 FROM generation_quality_reports WHERE task_id=$1 AND stage='output'",[candidate.task_id]))!.rowCount);
      assert.ok((await query("SELECT 1 FROM generation_quality_reports r JOIN fission_batch_tasks bt ON bt.task_id=r.task_id WHERE bt.batch_id=$1 AND r.stage='compiler' AND r.decision='qualified'",[batch.id]))!.rowCount);
    });
  }finally{
    globalThis.fetch=originalFetch;await app.close();mock.closeAllConnections();await new Promise<void>(r=>mock.close(()=>r()));Object.assign(storage,saved);await dispose();rmSync(fixtureDir,{recursive:true,force:true});
    if(redis===undefined)delete process.env.REDIS_URL;else process.env.REDIS_URL=redis;
    if(adaptation===undefined)delete process.env.REFERENCE_ADAPTATION_ENABLED;else process.env.REFERENCE_ADAPTATION_ENABLED=adaptation;
  }
});
