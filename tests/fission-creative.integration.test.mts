import { originalShotPromptBody } from '../apps/server/src/infrastructure/original-shot-prompt.ts';
import { qualityRetryPolicy } from '../apps/server/src/infrastructure/quality-resilience.ts';
import { expressionPlanFields } from '../apps/server/src/infrastructure/copywriting-policy.ts';
import { originalScriptContract } from '../apps/server/src/infrastructure/creative-output-contracts.ts';
import { validateOriginalPlan } from '../apps/server/src/infrastructure/original-plan.ts';
import { validateOutput } from '../apps/server/src/infrastructure/structured-output.ts';
import { originalProductionExample } from '../apps/server/src/infrastructure/original-production-example.ts';
import { assertScriptExpressiveness } from '../apps/server/src/infrastructure/script-expressiveness.ts';
import { compileVideoGenerationPlan } from '../apps/server/src/infrastructure/original-generation-clips.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { prepareProductReference } from '../apps/server/src/infrastructure/original-renderer.ts';
import { dispatchFissionBatches } from '../apps/server/src/modules/fission-batches.ts';
import { grantCredits } from '../apps/server/src/modules/billing/service.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { ENTERPRISE_AI_ORIGIN } from '../apps/server/src/infrastructure/ai-providers/enterprise-config.ts';
import { authorizeFissionSpendAccount,authorizeFissionTaskBudget } from '../apps/server/src/modules/fission-spend-commitments.ts';

const draftFixture = process.env.FISSION_DRAFT_FIRST_FIXTURE === '1';
const referenceFixture = process.env.FISSION_REFERENCE_ADAPTATION_FIXTURE === '1' || draftFixture;
test(draftFixture?'draft-first creation integrates once, persists editable drafts and confirms without audits or paid video dispatch':referenceFixture?'new creation uses attributed reference adaptation, director timelines, journals and edit invalidation':process.env.FISSION_SPEND_RECOVERY_FIXTURE==='1'?'actual batch retry commit inherits the stopped task cash budget and paid shot provenance without model dispatch':'creative workflow: scoped briefs, enterprise billing, automatic reference gate, partial retry, editing and separate video approval', {
  skip: !process.env.DATABASE_URL, timeout: 180000,
}, async () => {
  const dispose = await billingTestDatabase(), redis = process.env.REDIS_URL;
  const adaptationSetting = process.env.REFERENCE_ADAPTATION_ENABLED;
  const draftSetting=process.env.DRAFT_FIRST_ENABLED;
  process.env.DRAFT_FIRST_ENABLED=draftFixture?'true':'false';
  // This long-running fixture covers legacy saved-script and paid-video compatibility.
  process.env.REFERENCE_ADAPTATION_ENABLED = referenceFixture ? 'true' : 'false';
  delete process.env.REDIS_URL;
  const storage = getObjectStorage();
  const saved = { putObject: storage.putObject, readObject: storage.readObject, headObject: storage.headObject, inspectObject:storage.inspectObject,checkObject:storage.checkObject,isConfigured: storage.isConfigured, ensureBucket: storage.ensureBucket, deleteObject: storage.deleteObject };
  const objects = new Map<string, Buffer>();
  storage.isConfigured = () => true;
  storage.headObject = async () => true;
  storage.checkObject=async(_bucket,key)=>objects.has(key);
  storage.inspectObject=async(_bucket,key)=>objects.has(key)?{byteSize:objects.get(key)!.length,mimeType:key.endsWith('.png')?'image/png':'video/mp4'}:null;
  storage.ensureBucket = async () => 'fixture';
  storage.deleteObject = async (_bucket, key) => { objects.delete(key); return true; };
  storage.putObject = async p => { const bytes = Buffer.from(p.body); objects.set(p.objectKey, bytes); return { bucket: 'fixture', objectKey: p.objectKey, byteSize: bytes.length }; };
  storage.readObject = async (_bucket, key) => { const bytes = objects.get(key); assert.ok(bytes, key); return bytes; };
  const ffmpeg = (args: string[]) => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args], { maxBuffer: 8 * 1024 * 1024, windowsHide: true, timeout: 20000 });
  const video = ffmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=24:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
  const fixtureDir=mkdtempSync(join(tmpdir(),'fission-creative-'));
  ffmpeg(['-f','lavfi','-i','color=c=green:s=64x64:r=24:d=5','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ac','2',join(fixtureDir,'native.mp4')]);
  const nativeVideo=readFileSync(join(fixtureDir,'native.mp4'));
  const image = ffmpeg(['-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
  const mainImage = ffmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=64x64', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']);
  const mainUrl = 'https://images.example/cup.png';
  const failedScriptCalls = 2 + qualityRetryPolicy.maxRetries, resumedScriptCalls = failedScriptCalls + 1;
  const scriptRequests: string[][] = [], videoRequests: Buffer[] = [], imageDownloads: string[] = [];
  const wav = ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.7', '-ar', '24000', '-f', 'wav', 'pipe:1']);
  let failReference = !referenceFixture, failScript = !referenceFixture, referenceCalls = 0, scriptCalls = 0, videoCalls = 0, speechCalls = 0;
  let nativeScript='';
  let conceptCalls=0;
  let writeUnsupportedClaim = false, failVideoDownload = false;
  const audits: any[] = [];
  const auditImages: string[][] = [];
  let currentMainImage = mainImage;
  let failAudit = false;
  const method = { hookPattern: 'Question', pacing: 'Fast', demonstration: 'Details', conversion: 'Specifications', reusableTechniques: ['Close ups'], avoidCopying: ['Original creator'] };
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const part of req) chunks.push(Buffer.from(part));
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const content = body.messages.find((message: { role: string }) => message.role === 'user')?.content;
      const text = typeof content === 'string' ? content : content?.find((part: any) => part.type === 'text')?.text;
      if(draftFixture&&body.messages.some((message:any)=>message.role==='system'&&message.content.includes('你是短视频创作策划'))) {
        conceptCalls++;
        res.end(JSON.stringify({id:'integration-'+conceptCalls,choices:[{message:{content:JSON.stringify({prompt:'按商品资料展示容量，参考快节奏动作衔接；用户原文卖点完整保留',advisoryNotes:['用户陈述未独立核实；提示不阻止草稿交付']})}}]}));return;
      }
      if (text?.includes('"purpose":"fission-fact-audit"')) {
        const audit = JSON.parse(text); audits.push(audit);
        auditImages.push(Array.isArray(content) ? content.filter((part: any) => part.type === 'image_url').map((part: any) => part.image_url.url) : []);
        if(failAudit) {res.end(JSON.stringify({choices:[{message:{content:'{}'}}]}));return;}
        const unsupported = JSON.stringify(audit.plan).includes('永久保温');
        const unsupportedRequirement = audit.required?.includes('杯身为不锈钢') && !audit.facts.includes('杯身为不锈钢');
        const ordinary=audit.plan.shots.some((shot:any)=>shot.voiceover.includes('保暖'));
        if(referenceFixture&&!draftFixture) {
          const evidence=audit.evidenceCatalog.entries.find((entry:any)=>entry.shotIndex===1&&entry.field==='voiceover')??audit.evidenceCatalog.entries[0];
          const check={passed:true,reason:'本地测试审核通过',evidence:[evidence.id]};
          const reviewed={approved:true,issues:[],warnings:[],repairAction:'none',contentReview:{requiredFit:true,actionFeasible:true,narrativeComplete:true,readable:true,planConsistent:true},
            creativeReview:Object.fromEntries(['hook','benefitConnection','demonstration','spokenNaturalness','rhythm','platformFit','distinctness'].map(key=>[key,check])),
            referenceAdaptationReview:Object.fromEntries(['referenceConnection','productTransformation','progression','audioVisualRelation','userIntent'].map(key=>[key,check])),
            ...((audit.required??[]).length?{requiredBenefitReview:audit.required.map((_:unknown,index:number)=>({requirementIndex:index+1,coverage:'explicit',highlighted:true,reason:'测试展示',evidence:[{evidenceId:evidence.id}]}))}:{})};
          res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reviewed)}}]}));return;
        }
        const requiredBenefitReview=(audit.required??[]).map((_requirement:string,index:number)=>({requirementIndex:index+1,coverage:'explicit',highlighted:true,reason:'本测试模拟通过卖点表达核对',evidence:[{shotIndex:1,field:'voiceover',quote:audit.plan.shots[0].voiceover}]}));
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ approved: !unsupported && !unsupportedRequirement, repairAction:unsupported||unsupportedRequirement?'needs-input':'none', requiredBenefitReview, contentReview: {requiredFit:true,actionFeasible:true,narrativeComplete:true,readable:true,planConsistent:true}, ...(referenceFixture?{creativeReview:Object.fromEntries(['hook','benefitConnection','demonstration','spokenNaturalness','rhythm','platformFit','distinctness'].map(key=>[key,{passed:true,reason:'本稿表达关系成立',evidence:[audit.plan.shots[0].voiceover]}])),referenceAdaptationReview:Object.fromEntries(['referenceConnection','productTransformation','progression','audioVisualRelation','userIntent'].map(key=>[key,{passed:true,reason:'适配落地',evidence:[audit.plan.shots[0].voiceover]}]))}:{}), issues: unsupported ? ['没有永久保温的商品事实'] : unsupportedRequirement ? ['杯身为不锈钢缺少已确认商品事实，不能按客观材质要求创作'] : [], warnings:ordinary?['第1镜头口播“保暖”缺少已确认资料，可补充商品说明核实']:[] }) } }] }));
        return;
      }
      if(referenceFixture && text?.includes('"referenceEvidence":')) {
        conceptCalls++;
        const data=JSON.parse(text),observation=data.referenceEvidence.observations[0];
        const concept={mechanisms:[{id:'m1',function:'商品细节展示',relationship:'展示细节后形成整体认识',interpretation:'可能让人看清商品，不保证爆款',evidence:[{observationId:observation.id,quote:observation.text.slice(0,120)}]}],
          concepts:['结构观察','日常对照','局部悬念'].map(angle=>({angle,hook:'先展示细节',demonstration:'展示当前杯子',payoff:'完整杯身',factIds:[1],expressionPlan:Object.fromEntries(expressionPlanFields.map(key=>[key,'用当前杯子细节和具体场景自然口语表达'])),whyItFitsProduct:'容量与杯身展示适配',mappings:[{mechanismId:'m1',decision:'replace',reason:'替换为当前杯子',productFactIds:[1],expression:'观察杯身结构'}]})),selectedIndex:0,selectionReason:'结构观察最贴合杯子'};
        res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(concept)}}]}));return;
      }
      const isReference = body.model === 'fixture-vision';
      if (isReference) referenceCalls++;
      else {
        scriptCalls++;
        scriptRequests.push(body.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []).filter((part: any) => part.type === 'image_url').map((part: any) => part.image_url.url));
      }
      if(isReference&&failReference){res.statusCode=400;res.end(JSON.stringify({error:{message:'Fixture reference rejected'}}));return;}
      if (!isReference && failScript && scriptCalls >= 2) {
        res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] })); return;
      }
      const result = isReference ? { scene: 'Original reference room', creativeMethod: method,
        shots: [{ visual: 'Original green room', sourceStartSeconds: 0, sourceEndSeconds: 5, sellingPoint: 'Reference demonstration' }] }
        : { title: 'New desk scene ' + scriptCalls, creativeConcept: 'New product scene ' + scriptCalls, adaptationNotes: 'New design', publishCopy: 'Product copy',
          shots: [{ index: 1, durationSeconds: 5, visual: 'A novel white desk ' + scriptCalls, videoPrompt: 'A novel white desk ' + scriptCalls,
            voiceover: writeUnsupportedClaim ? '永久保温' : '桌边水杯' + scriptCalls, sellingPoint: '容量500ml', factIds: [1] }] };
      if (!isReference) Object.assign(result, { adaptation: {strategyVersion:1,sourceDurationSeconds:JSON.parse(text).sourceDurationSeconds,targetDurationSeconds:5,coreObjective:'展示容量',selectedFactIds:[1],retainedMethods:['demonstration'],omittedMethods:[{method:'hookPattern',reason:'time-budget'},{method:'pacing',reason:'optional-expression'},{method:'conversion',reason:'time-budget'}],actionOutline:[{shotIndex:1,action:'缓缓转动杯身'}]} });
      if (!isReference) {
        Object.assign(result, originalProductionExample(result.shots, { name: '白色水杯', facts: ['容量500ml'], appearance: 'White cylinder', prohibitedClaims: '', imageAssetIds: [] }, referenceFixture));
        if(referenceFixture) {
          for(const shot of result.shots) Object.assign(shot,{shotPlan:{version:1,purpose:'展示商品',durationSeconds:5,subject:'当前杯子',setting:shot.visual,productEvidenceRefs:[1],openingState:'杯身正面',actionBeats:[{start:0,end:1.5,action:'拿起杯子',endState:'杯身靠近镜头'},{start:1.5,end:3,action:'转动杯身展示结构',endState:'杯身侧面可见'},{start:3,end:5,action:'打开杯盖展示杯沿',endState:'完整杯沿可见'}],cameraPlan:{framing:'close-up',movement:'push-in',speed:'moderate',target:'杯身'},endingState:'完整杯身可见',performance:'无人物',voiceover:shot.voiceover,delivery:{emotion:'自然',emphasis:[],pauseAfter:[]},soundDesign:{music:'',effects:[]},editPlan:{transition:'cut',caption:''},continuityGroup:'cup'}});
          Object.assign(result,{timelineTrace:(result as any).storyTimeline.beats.map((beat:any)=>({beatId:beat.id,mechanismIds:['m1'],audienceChange:'看清目标商品结构',audioVisualRelation:'口播提示配合画面展示'}))});
        }
        writeUnsupportedClaim = false;
      }
      let response:unknown=result;
      if(referenceFixture&&!draftFixture&&!isReference) {
        const normalized=validateOriginalPlan(result,{name:'白色水杯',facts:['容量500ml'],appearance:'White cylinder',prohibitedClaims:'',imageAssetIds:[]});
        const canonical={...normalized,timelineTrace:(result as any).timelineTrace};
        const project=(value:any,schema:any):any=>schema.anyOf?(value??null):schema.type==='object'?Object.fromEntries(Object.entries(schema.properties).map(([key,child])=>[key,project(value?.[key],child)])):schema.type==='array'?(value??[]).map((item:any)=>project(item,schema.items)):schema.type==='string'&&schema.minLength===0?(value??''):value;
        const contract=originalScriptContract({factCount:1,director:true,reference:true,batch:false,repair:false});
        response=project(canonical,contract.schema);
        const issues=validateOutput(response,contract);
        assert.deepEqual(issues,[],'fixture canonical response must match the current contract');
      }
      res.end(JSON.stringify({ id: randomUUID(), choices: [{ message: { content: JSON.stringify(response) } }] })); return;
    }
    if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'fixture-asr',capability:'transcription'},{id:'fixture-ocr',capability:'subtitle-ocr'}]}));return;}
    if(req.url==='/v1/audio/transcriptions'){res.end(JSON.stringify({language:'zh',segments:[{start:.2,end:4.5,text:nativeScript,avg_logprob:-.1,no_speech_prob:.01}]}));return;}
    if(req.url==='/v1/video/subtitles'){res.end(JSON.stringify({duration:5,model:'fixture-ocr',segments:[],coverage:{version:1,complete:true,processedSeconds:5,sampleInterval:.5,sampleCount:10,region:'lower-40-93-percent'}}));return;}
    if(req.url==='/v1/sub2api/videos/pricing'){res.end(JSON.stringify({...JSON.parse(Buffer.concat(chunks).toString()),pricing_version:'mock-v1',billing_mode:'per_second',unit_price:'0.01',currency:'USD',amount:'0.05',quote_token:'mock-quote',expires_at:new Date(Date.now()+60000).toISOString()}));return;}
    if (req.url === '/v1/audio/speech') { speechCalls++; res.setHeader('content-type', 'audio/wav'); res.end(wav); return; }
    if (req.url === '/v1/videos' && req.method === 'POST') {
      videoCalls++; videoRequests.push(Buffer.concat(chunks));
      const form=await new Request(baseUrl,{method:'POST',headers:{'content-type':req.headers['content-type']!},body:Buffer.concat(chunks)}).formData();
      nativeScript=(originalShotPromptBody(String(form.get('prompt'))).audio as {spokenScript:string}).spokenScript;
      res.end(JSON.stringify({ id: 'clip-' + videoCalls, status: 'completed', seconds: '5' })); return;
    }
    if (req.url?.endsWith('/content')) {
      if (failVideoDownload) { res.statusCode = 403; res.end(); return; }
      res.setHeader('content-type', 'video/mp4'); res.end(nativeVideo); return;
    }
    res.end(JSON.stringify({ id:req.url?.split('/').at(-1),status: 'completed', seconds: '5' }));
  });
  await new Promise<void>(r => provider.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + (provider.address() as any).port;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=(input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    assert.ok(url.origin===baseUrl||url.origin===ENTERPRISE_AI_ORIGIN,'Real supplier calls are forbidden');
    return originalFetch(url.origin===ENTERPRISE_AI_ORIGIN?baseUrl+url.pathname+url.search:input,init);
  };
  const app = buildApp({downloadFissionProductImage:async url=>{imageDownloads.push(url);return currentMainImage;}}); app.log.level = draftFixture?'error':'silent';
  const org = randomUUID(), workspace = randomUUID(), user = randomUUID(), product = randomUUID(), picture = randomUUID(), source = randomUUID(), asset = randomUUID();
  let token = '';
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown, expected = 200) => {
    const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, expected, response.body); return response.json().data;
  };
  try {
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Creative workflow fixture']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Creative workflow fixture']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', 'Operator']);
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, workspace]);
      await c.query('INSERT INTO user_access_policies(user_id,can_generate_video) VALUES($1,false)', [user]);
      await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '1 month')", [org, user]);
      await grantCredits(c, { organizationId: org, workspaceId: workspace, actorId: user, credits: 1000, kind: 'gift', key: 'creative-fixture', note: 'Test' });
      for (const [capability, model] of [['storyboard', 'fixture-story'], ['video_analysis', 'fixture-vision'], ['speech', 'fixture-speech'],['transcription','fixture-asr'],['video_generation','seedance-2.0-mini']]) await c.query('INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,enabled) VALUES($1,$2,$3,$4,true)', [capability, baseUrl, 'local-fixture', model]);
      await c.query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[org]);
      for(const [capability,model] of [['storyboard','fixture-story'],['video_analysis','fixture-vision'],['video_generation','seedance-2.0-mini']]){
        const configId=randomUUID();
        await c.query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret,key_suffix,enabled) VALUES($1,$2,$3,$4,$5::jsonb,'test',true)",[configId,org,capability,model,JSON.stringify(encryptSecret('mock-only-key'))]);
        await c.query('INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,$2,$3)',[org,capability,configId]);
        await c.query('INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret) SELECT id,1,model,secret FROM enterprise_ai_configs WHERE id=$1',[configId]);
      }
      const brief = { name: '白色水杯', facts: ['容量500ml'], appearance: 'White cylinder', prohibitedClaims: '', imageAssetIds: [picture], revision: randomUUID() };
      await c.query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)', [product, workspace, 'Cup', JSON.stringify({ imageUrl: mainUrl, fissionProductBrief: brief })]);
      for (const [id, key, type, mime, bytes] of [[picture, 'product.png', 'image', 'image/png', image], [asset, 'source.mp4', 'video', 'video/mp4', video]] as const) {
        objects.set(key, bytes);
        await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,$4,$5,$6,'ready')", [id, workspace, key, type, mime, bytes.length]);
      }
      await c.query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)', [source, workspace, product, asset, 'Reference']);
    });
    token = (await createSession(user, workspace)).token;
    const productPath = '/api/v1/fission-pipeline/products/' + product;
    const storedBrief = await call('GET', productPath);
    assert.deepEqual(storedBrief.facts,[],'catalog reads must not disclose a private legacy brief');
    await call('PUT', productPath + '/images', { imageAssetIds: [] },409);
    await call('PUT', productPath, { ...storedBrief, mainImageUrl: 'https://untrusted.example/other.png' },409);
    const ownedBriefPath=(batchId:string,itemId:string)=>'/api/v1/fission-batches/'+batchId+'/items/'+itemId+'/product-brief';
    const saveBrief=async(batchId:string,itemId:string,changes:Record<string,unknown>)=>{
      const ownedPath=ownedBriefPath(batchId,itemId),current=await call('GET',ownedPath);
      return call('PUT',ownedPath,{...current,...changes,expectedRevision:current.revision??null});
    };
    const initialBrief={name:'白色水杯',facts:['容量500ml'],appearance:'White cylinder',prohibitedClaims:'',imageAssetIds:[]};
    let batch = await call('POST', '/api/v1/fission-batches', { sourceIds: [source], requestKey: randomUUID() });
    const path = '/api/v1/fission-batches/' + batch.id;
    const confirmedInitial=await saveBrief(batch.id,batch.items[0].id,initialBrief);
    assert.equal(confirmedInitial.hasMainImage,true);assert.deepEqual(confirmedInitial.imageAssetIds,[]);
    assert.deepEqual((await call('GET',productPath)).facts,[],'owned saves cannot write shared catalog facts');
    batch=await call('GET',path);
    batch = await call('PATCH', path + '/items/' + batch.items[0].id, { revision: batch.items[0].revision, count: 2 });
    await call('GET', path);
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n, 0);
    const plan = (stage: string) => call('POST', path + '/plan', { stage, itemIds: [batch.items[0].id], requestKey: randomUUID() });
    const first = await plan('create'); assert.equal(first.specs.length, 2); assert.equal(first.maxCredits, 0);
    assert.equal(first.costBreakdown.upstreamBilling,'enterprise-key');
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n, 0);
    await call('POST', path + '/commit', { operationId: first.operationId });
    await call('POST', path + '/commit', { operationId: first.operationId });
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n, 2);
    const drain = async () => {
      for (let n = 0; n < 6; n++) {
        const ids = await dispatchFissionBatches(); if (!ids.length) break;
        for (const id of ids) {
          const row = (await query('SELECT task_type FROM generation_tasks WHERE id=$1', [id]))!.rows[0];
          await processGenerationJob({ data: { taskId: id, workspaceId: workspace, jobType: row.task_type }, log: async () => undefined, updateProgress: async () => undefined } as never, {
            downloadProductImage: async url => { imageDownloads.push(url); return currentMainImage; },
          });
        }
      }
      batch = await call('GET', path); return batch;
    };
    await drain();
    if(draftFixture) {
      const storyboard=batch.items[0].tasks.find((t:any)=>t.stage==='storyboard');
      assert.equal(storyboard.status,'succeeded',JSON.stringify(batch.items[0].tasks));
      assert.equal(conceptCalls,1);assert.equal(scriptCalls,2);assert.equal(audits.length,0);assert.equal(videoCalls,0);
      assert.ok(batch.items[0].storyboardToken,JSON.stringify(batch.items[0]));
      const version=(await query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1',[storyboard.id]))!.rows[0].parameters;
      assert.equal(version.draftFirstVersion,1);assert.equal(version.factAuditVersion,undefined);
      const output=version.aiStructuredOutput;assert.equal(output.variants.length,2);assert.ok(output.comprehensiveBrief.prompt);
      const rows=(await query('SELECT stage,count(*)::int AS n FROM generation_creative_requests WHERE task_id=$1 GROUP BY stage',[storyboard.id]))!.rows;
      assert.deepEqual(Object.fromEntries(rows.map(r=>[r.stage,r.n])),{concept:1,script:2});
      const edited=structuredClone(output);edited.variants[0].shots[0].voiceover='用户原文'.repeat(100);
      edited.variants[0].shots[0].shotPlan.voiceover=edited.variants[0].shots[0].voiceover;
      edited.variants[0].shots[0].shotPlan.actionBeats=[];
      edited.variants[0].shots[0].durationSeconds=0;
      batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{storyboardOutput:edited}});
      assert.ok(batch.items[0].storyboardToken,'incomplete execution still permits draft confirmation');
      batch=await call('POST',path+'/confirm-storyboard',{itemId:batch.items[0].id,token:batch.items[0].storyboardToken});
      assert.equal(batch.items[0].storyboardConfirmed,true);
      assert.equal(scriptCalls,2);assert.equal(conceptCalls,1);assert.equal(audits.length,0);
      assert.equal(batch.items[0].draft.storyboardOutput.variants[0].shots[0].voiceover,edited.variants[0].shots[0].voiceover);
      await query('UPDATE user_access_policies SET can_generate_video=true WHERE user_id=$1',[user]);
      token=(await createSession(user,workspace)).token;
      const invalidVideo=await plan('generate');assert.equal(invalidVideo.specs.length,0);
      assert.ok(invalidVideo.skipped.length,'technical execution must fail before any paid video dispatch');assert.equal(videoCalls,0);
      batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{storyboardOutput:output}});
      const regen=await plan('create');assert.equal(regen.specs.length,1,JSON.stringify(regen));
      await call('POST',path+'/commit',{operationId:regen.operationId});await drain();
      assert.equal(conceptCalls,1,'unchanged input reuses the comprehensive prompt across new tasks');assert.equal(scriptCalls,4);assert.equal(audits.length,0);
      batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{comprehensiveBrief:null,comprehensivePromptRevision:1}});
      const reintegrate=await plan('create');assert.equal(reintegrate.specs.length,1);
      await call('POST',path+'/commit',{operationId:reintegrate.operationId});await drain();
      assert.equal(conceptCalls,2,'explicit reintegration does not reuse the previous prompt');assert.equal(scriptCalls,6);assert.equal(audits.length,0);assert.equal(videoCalls,0);
      const finalDraft=structuredClone(batch.items[0].draft.storyboardOutput);
      finalDraft.variants[0].adaptation={};
      for(const variant of finalDraft.variants)variant.storyTimeline.sellingPointCoverage=[];
      batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{storyboardOutput:finalDraft}});
      batch=await call('POST',path+'/confirm-storyboard',{itemId:batch.items[0].id,token:batch.items[0].storyboardToken});
      const videoPlan=await plan('generate');assert.equal(videoPlan.specs.length,1,JSON.stringify(videoPlan));
      await call('POST',path+'/commit',{operationId:videoPlan.operationId});
      assert.equal(videoCalls,0,'planning and committing only enqueue video work; fixture never dispatches paid jobs');
      assert.equal(audits.length,0);assert.equal(scriptCalls,6);
      const videoTask=(await query("SELECT g.id,g.parameters FROM generation_tasks g JOIN fission_batch_tasks bt ON bt.task_id=g.id WHERE bt.batch_id=$1 AND bt.stage='generate' ORDER BY g.created_at DESC LIMIT 1",[batch.id]))!.rows[0];
      const originalStoryboard=videoTask.parameters.confirmedStoryboard;
      const failedMetadata=(code:string)=>JSON.stringify({metadata:{videoAttempt:{stage:'poll',upstreamCode:code,contentRejectionReason:'效果承诺不符合要求'}}});
      await query("UPDATE generation_tasks SET status='failed',error_code='VIDEO_PROVIDER_JOB_FAILED',provider_result=$2::jsonb WHERE id=$1",[videoTask.id,failedMetadata('invalid_api_key')]);
      const technical=await plan('revise');assert.equal(technical.specs.length,0,'technical failures cannot rewrite scripts');
      await query("UPDATE generation_tasks SET provider_result=$2::jsonb WHERE id=$1",[videoTask.id,failedMetadata('ContentModerationFailed')]);
      batch=await call('GET',path);
      assert.equal(batch.items[0].tasks.find((t:any)=>t.id===videoTask.id).contentRejection.reason,'效果承诺不符合要求');
      const revisionKey=randomUUID();
      const revision=await call('POST',path+'/plan',{stage:'revise',itemIds:[batch.items[0].id],requestKey:revisionKey});
      assert.equal(revision.specs.length,1,JSON.stringify(revision));assert.equal(revision.specs[0].stage,'storyboard');
      const repeated=await call('POST',path+'/plan',{stage:'revise',itemIds:[batch.items[0].id],requestKey:revisionKey});
      assert.equal(repeated.operationId,revision.operationId);
      const feedback=revision.specs[0].body.parameters.rejectionFeedback;
      assert.equal(feedback.receipts[0].taskId,videoTask.id);assert.equal(feedback.receipts[0].reason,'效果承诺不符合要求');
      assert.deepEqual(feedback.originalConfirmedStoryboard,originalStoryboard);
      await call('POST',path+'/commit',{operationId:revision.operationId});
      await call('POST',path+'/commit',{operationId:revision.operationId});
      batch=await call('GET',path);assert.equal(batch.items[0].storyboardConfirmed,false);
      await drain();
      assert.equal(conceptCalls,2,'revision reuses the saved comprehensive prompt');assert.equal(scriptCalls,8);assert.equal(audits.length,0);assert.equal(videoCalls,0);
      assert.equal(batch.items[0].storyboardConfirmed,false,'the new version needs explicit confirmation');
      assert.notEqual(batch.items[0].tasks.find((t:any)=>t.stage==='storyboard').id,storyboard.id);
      assert.equal((await query('SELECT status FROM generation_tasks WHERE id=$1',[videoTask.id]))!.rows[0].status,'failed','original video task is preserved');
      assert.ok((await query('SELECT id FROM generation_versions WHERE task_id=$1',[storyboard.id]))!.rowCount,'original script version is preserved');
      return;
    }
    if(referenceFixture) {
      const storyboard=batch.items[0].tasks.find((t:any)=>t.stage==='storyboard');
      assert.equal(storyboard.status,'succeeded',JSON.stringify(batch.items[0].tasks));
      assert.equal(conceptCalls,2);assert.equal(scriptCalls,2);assert.equal(audits.length,2);assert.equal(videoCalls,0);
      assert.ok(batch.items[0].storyboardToken);
      const parameters=(await query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1',[storyboard.id]))!.rows[0].parameters;
      assert.equal(parameters.referenceAdaptationVersion,1);assert.equal(parameters.creativePolicyVersion,1);assert.equal(parameters.directorPlanVersion,1);
      assert.equal(parameters.scriptExpressivenessVersion,1);
      const output=parameters.aiStructuredOutput;
      assert.equal(output.variants.length,2);
      for(const variant of output.variants) {
        assert.ok(variant.referenceAdaptation.review.checks.every((c:any)=>c.passed));
        assert.equal(variant.referenceAdaptation.timelineTrace[0].beatId,variant.storyTimeline.beats[0].id);
        assert.ok(variant.shots[0].shotPlan);
        assert.doesNotThrow(()=>assertScriptExpressiveness(variant));
        const execution=compileVideoGenerationPlan([variant],'seedance-2.0-mini');
        assert.equal(execution.requestCount,1,'creative beats must not become additional paid video requests');
        assert.equal(execution.variants[0].clips[0].requestedDurationSeconds,5);
      }
      const rows=(await query('SELECT stage,count(*)::int AS n FROM generation_creative_requests WHERE task_id=$1 GROUP BY stage',[storyboard.id]))!.rows;
      assert.deepEqual(Object.fromEntries(rows.map(r=>[r.stage,r.n])),{concept:2,script:2,audit:2});
      const edited=structuredClone(output);edited.variants[0].shots[0].voiceover='桌边杯身新观察';edited.variants[0].shots[0].shotPlan.voiceover='桌边杯身新观察';
      batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{storyboardOutput:edited}});
      assert.equal(batch.items[0].draft.storyboardOutput.variants[0].referenceAdaptation.review,undefined);
      assert.ok(batch.items[0].draft.storyboardOutput.variants[0].referenceAdaptation.selected);
      assert.equal(videoCalls,0,'editing and script review never submit a video');
      return;
    }
    assert.equal(scriptCalls, 0, 'failed reference cannot trigger a creative request');
    const failedReference = batch.items[0].tasks.find((t: any) => t.stage === 'transcript');
    assert.equal(failedReference.status, 'failed');
    assert.ok(referenceCalls>0,JSON.stringify(batch.items[0].tasks));
    assert.equal(failedReference.progress, 60, 'reference failure keeps the last completed checkpoints');
    assert.equal(failedReference.progressInfo.kind, 'units');
    assert.ok(batch.items[0].tasks.some((t: any) => t.errorCode === 'REFERENCE_DEPENDENCY_FAILED'));
    assert.equal((await query("SELECT count(*)::int AS n FROM billing_reservations WHERE status='reserved'"))!.rows[0].n, 0);
    batch = await call('PATCH', path + '/items/' + batch.items[0].id, { revision: batch.items[0].revision, draft: { requiredFacts: ['容量500ml'] } });
    failReference = false;
    const retry = await plan('retry'); assert.equal(retry.specs.length, 2);
    assert.deepEqual(retry.specs.find((s: any) => s.stage === 'storyboard').body.parameters.requiredFacts, ['容量500ml']);
    await call('POST', path + '/commit', { operationId: retry.operationId }); await drain();
    assert.equal(scriptCalls, failedScriptCalls); assert.ok(batch.items[0].tasks.some((t: any) => t.stage === 'storyboard' && t.status === 'failed'));
    const failedScript = batch.items[0].tasks.find((t: any) => t.stage === 'storyboard');
    assert.equal(failedScript.progress, 57, 'one validated version plus the next script request: '+JSON.stringify(batch.items[0].tasks));
    assert.equal(failedScript.progressInfo.completed, 4, 'saving the script checkpoint must not reset progress');
    assert.equal(failedScript.progressInfo.total, 7);
    const completedReferenceCalls = referenceCalls;
    const boardRetry = await plan('retry'); assert.equal(boardRetry.specs.length, 1);
    failScript = false;
    await call('POST', path + '/commit', { operationId: boardRetry.operationId }); await drain();
    assert.equal(scriptCalls, resumedScriptCalls, 'retry requests only the missing script, not the completed version');
    assert.equal(referenceCalls, completedReferenceCalls, 'reference understanding is reused');
    assert.ok(batch.items[0].storyboardToken, JSON.stringify(batch.items[0]));
    assert.equal(batch.items[0].adaptationSummary.version, 1);
    assert.equal(batch.items[0].adaptationSummary.status, 'needs-review');
    assert.equal(batch.items[0].adaptationSummary.coverage.mode, 'no-audio');
    assert.equal(batch.items[0].adaptationSummary.methods.length, 4);
    assert.ok(batch.items[0].adaptationSummary.methods.every((m: any) => m.available));
    const summaryText = JSON.stringify(batch.items[0].adaptationSummary);
    for (const hidden of ['Original reference room', 'Question', 'Specifications', 'Close ups']) assert.ok(!summaryText.includes(hidden));
    const summaryReadTaskCount = (await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n;
    const readCalls = referenceCalls + scriptCalls;
    const readAgain = await call('GET', path);
    assert.deepEqual(readAgain.items[0].adaptationSummary, batch.items[0].adaptationSummary);
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n, summaryReadTaskCount);
    assert.equal(referenceCalls + scriptCalls, readCalls, 'reading safe summaries must not invoke models');
    assert.deepEqual(scriptRequests, Array.from({ length: resumedScriptCalls }, () => [`data:image/png;base64,${mainImage.toString('base64')}`]));
    assert.deepEqual(auditImages, [scriptRequests[0],scriptRequests[resumedScriptCalls-1]], 'automatic audits receive identical image messages');
    const updateMain = (url: string) => query("UPDATE products SET metadata=jsonb_set(metadata,'{imageUrl}',to_jsonb($2::text)) WHERE id=$1", [product, url]);
    await updateMain(mainUrl + '?updated');
    assert.equal((await call('GET', path)).items[0].storyboardToken, null, 'changing the main image invalidates prior scripts');
    assert.equal((await call('GET', path)).items[0].adaptationSummary.status, 'needs-review');
    await updateMain(mainUrl);
    assert.equal((await query('SELECT count(*)::int AS n FROM fission_transcript_reviews'))!.rows[0].n, 0, 'automatic reference validation must not forge human confirmation');
    const referenceTask = batch.items[0].tasks.find((t: any) => t.stage === 'transcript');
    const versions = await call('GET', '/api/v1/generation-tasks/' + referenceTask.id + '/versions');
    assert.equal(versions[0].parameters.analysisEvidence, undefined);
    const detail = await call('GET', '/api/v1/generation-tasks/' + referenceTask.id); assert.equal(detail.providerResult, null);
    await call('GET', '/api/v1/fission-pipeline/transcripts/' + referenceTask.id, undefined, 403);
    assert.equal((await plan('generate')).specs.length, 0, 'final scripts require explicit approval');
    batch = await call('POST', path + '/confirm-storyboard', { itemId: batch.items[0].id, token: batch.items[0].storyboardToken });
    assert.equal(batch.items[0].adaptationSummary.status, 'current');
    const oldToken = batch.items[0].storyboardToken;
    const savedOutput = structuredClone(batch.items[0].draft.storyboardOutput);
    const callsBeforeEditing = [referenceCalls, scriptCalls, audits.length, speechCalls, videoCalls];
    for (const [field, label] of [['voiceover', '口播'], ['subtitle', '字幕']]) {
      const overBudget = structuredClone(savedOutput); overBudget.variants[0].shots[0][field] = '字'.repeat(30);
      batch = await call('PATCH', path + '/items/' + batch.items[0].id, { revision: batch.items[0].revision, draft: { storyboardOutput: overBudget } });
      assert.deepEqual(batch.items[0].draft.storyboardOutput, overBudget, 'an invalid draft remains saved and editable');
      assert.equal(batch.items[0].storyboardToken, null);
      assert.equal(batch.items[0].storyboardConfirmed, false);
      assert.ok(batch.items[0].readiness.includes(label + '有 30 字'));
      assert.match(batch.items[0].readiness, /5 秒最多 25 字/);
      assert.ok(batch.items[0].storyboardValidation.issues.some((issue:any)=>issue.variantIndex===0&&issue.shotIndex===0&&issue.field===field&&issue.actual===30&&issue.limit===25));
      assert.equal(batch.items[0].storyboardValidation.constraints[0].fields[0].recommended,20);
      batch = await call('GET', path);
      assert.deepEqual(batch.items[0].draft.storyboardOutput, overBudget, 'refresh retains the edited draft');
    }
    const multipleIssues=structuredClone(savedOutput);
    multipleIssues.variants[0].shots[0].voiceover='字'.repeat(30);
    multipleIssues.variants[1].shots[0].subtitle='字'.repeat(30);
    batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{storyboardOutput:multipleIssues}});
    assert.deepEqual(batch.items[0].storyboardValidation.issues.map((issue:any)=>[issue.variantIndex,issue.field]),[[0,'voiceover'],[1,'subtitle']],'all variants return their actionable issues together');
    batch = await call('PATCH', path + '/items/' + batch.items[0].id, { revision: batch.items[0].revision, draft: { storyboardOutput: savedOutput } });
    assert.equal(batch.items[0].storyboardToken, oldToken, 'correcting the draft restores confirmation eligibility');
    assert.equal(batch.items[0].readiness, '');
    assert.equal(batch.items[0].storyboardConfirmed, false, 'saving must not silently approve the script');
    assert.deepEqual([referenceCalls, scriptCalls, audits.length, speechCalls, videoCalls], callsBeforeEditing, 'draft saves and reads never call a model');
    const ordinary=structuredClone(savedOutput);
    ordinary.variants[0].shots[0].voiceover='保暖又好看';
    ordinary.variants[0].claimWarnings=['客户端伪造提醒'];
    batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{storyboardOutput:ordinary}});
    assert.deepEqual(batch.items[0].storyboardWarnings,[],'unreviewed client warnings are not authoritative');
    const reviewCalls=audits.length;
    batch=await call('POST',path+'/confirm-storyboard',{itemId:batch.items[0].id,token:batch.items[0].storyboardToken});
    assert.equal(batch.items[0].storyboardConfirmed,true,'ordinary unverified benefit is nonblocking');
    assert.deepEqual(batch.items[0].storyboardWarnings,[{variantIndex:0,message:'第1镜头口播“保暖”缺少已确认资料，可补充商品说明核实'}]);
    const confirmationAudits=audits.slice(reviewCalls);
    assert.ok(confirmationAudits.every(audit=>audit.deliveryExecution.policy.includes('不写入issues或warnings')));
    assert.ok(confirmationAudits.every(audit=>audit.deliveryExecution.soundEffectsEnabled===(batch.items[0].draft.recreationOptions?.soundEffects!==false)));
    assert.deepEqual(batch.items[0].draft.storyboardOutput,ordinary,'confirmation does not rewrite operator copy');
    assert.equal(batch.items[0].draft.claimReview,undefined,'internal review is not editable public draft data');
    assert.equal(audits.length,reviewCalls+2,'all variants still audited');
    const reminders=batch.items[0].storyboardWarnings;
    batch=await call('GET',path);
    assert.deepEqual(batch.items[0].storyboardWarnings,reminders,'reminders survive refresh');
    batch=await call('POST',path+'/confirm-storyboard',{itemId:batch.items[0].id,token:batch.items[0].storyboardToken});
    assert.equal(audits.length,reviewCalls+2,'idempotent confirmation does not re-audit');
    assert.deepEqual(batch.items[0].storyboardWarnings,reminders,'idempotent confirmation preserves reminders');
    assert.deepEqual([referenceCalls,scriptCalls,speechCalls,videoCalls],[callsBeforeEditing[0],callsBeforeEditing[1],0,0],'no extra script, speech or video generation');
    ordinary.variants[0].shots[0].voiceover='容量五百毫升';
    batch=await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{storyboardOutput:ordinary}});
    assert.deepEqual(batch.items[0].storyboardWarnings,[],'editing invalidates old review');
    batch=await call('POST',path+'/confirm-storyboard',{itemId:batch.items[0].id,token:batch.items[0].storyboardToken});
    assert.deepEqual(batch.items[0].storyboardWarnings,[],'fresh clean review clears reminders');
    const unsafe = structuredClone(batch.items[0].draft.storyboardOutput); unsafe.variants[0].shots[0].voiceover = '永久保温';
    batch = await call('PATCH', path + '/items/' + batch.items[0].id, { revision: batch.items[0].revision, draft: { storyboardOutput: unsafe } });
    await call('POST', path + '/confirm-storyboard', { itemId: batch.items[0].id, token: batch.items[0].storyboardToken }, 409);
    assert.equal((await call('GET',path)).items[0].storyboardConfirmed,false,'guaranteed effect remains blocked');
    assert.equal((await plan('generate')).specs.length, 0);
    const output = structuredClone(batch.items[0].draft.storyboardOutput); output.variants[0].title = 'Operator edited title';
    output.variants[0].shots[0].voiceover = '容量500ml';
    batch = await call('PATCH', path + '/items/' + batch.items[0].id, { revision: batch.items[0].revision, draft: { storyboardOutput: output } });
    assert.equal(batch.items[0].storyboardConfirmed, false);
    await call('POST', path + '/confirm-storyboard', { itemId: batch.items[0].id, token: oldToken }, 409);
    batch = await call('POST', path + '/confirm-storyboard', { itemId: batch.items[0].id, token: batch.items[0].storyboardToken });
    await call('POST', path + '/plan', { stage: 'generate', itemIds: [batch.items[0].id], requestKey: randomUUID() }, 403);
    assert.deepEqual(auditImages.at(-1),scriptRequests[0],'manual edit review uses the identical reference image');
    assert.equal(videoCalls, 0);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[user]);
    await query("UPDATE memberships SET role='platform_admin' WHERE user_id=$1",[user]);
    await query("INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'api-credentials',$2::jsonb)",[workspace,JSON.stringify({providers:{fission_video:{publicConfig:{durationSeconds:15}}}})]);
    token=(await createSession(user,workspace)).token;
    batch=await call('GET',path);
    assert.equal(batch.items[0].storyboardToken,null,'changed duration invalidates final script approval');
    assert.equal((await plan('generate')).specs.length,0,'stale duration cannot reach video rendering');
    assert.equal((await plan('create')).specs.length,1,'duration change reuses reference but requires new scripts');
    await query("UPDATE memberships SET role='brand_operator' WHERE user_id=$1",[user]);
    await query('DELETE FROM platform_administrators WHERE user_id=$1',[user]);
    token=(await createSession(user,workspace)).token;
    assert.equal((await plan('generate')).specs.length,0,'switching roles must not silently restore old video settings');
    await call('PUT','/api/v1/fission-pipeline/video-config',{durationSeconds:5,size:'720x1280'});
    batch=await call('GET',path);
    await query('UPDATE user_access_policies SET can_generate_video=true WHERE user_id=$1', [user]);
    await query("UPDATE platform_ai_capabilities SET voice='fixture-voice' WHERE capability='video_generation'");
    token = (await createSession(user, workspace)).token;
    batch=await call('GET',path);
    batch=await call('POST',path+'/confirm-storyboard',{itemId:batch.items[0].id,token:batch.items[0].storyboardToken});
    const generate = await plan('generate'); assert.equal(generate.total, 1, JSON.stringify(generate.skipped));
    assert.equal(generate.specs[0].body.type,'batch-fission');assert.equal(generate.specs[0].body.parameters.count,2);assert.equal(generate.maxCredits,0);
    const confirmedVoice=(await query("SELECT voice FROM platform_ai_capabilities WHERE capability='speech'"))!.rows[0].voice;
    const approvedToken=batch.items[0].storyboardToken;
    const beforeVoiceChange={tasks:(await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,
      reservations:(await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n};
    await query("UPDATE platform_ai_capabilities SET voice='different-fixture-voice' WHERE capability='speech'");
    const changedVoice=await call('GET',path);
    assert.equal(changedVoice.items[0].storyboardToken,approvedToken,'independent TTS voice is not part of native audio execution');
    assert.equal(changedVoice.items[0].storyboardConfirmed,true);
    await call('PUT','/api/v1/fission-pipeline/video-config',{durationSeconds:5,size:'1280x720'});
    await call('POST',path+'/commit',{operationId:generate.operationId},409);
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,beforeVoiceChange.tasks);
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,beforeVoiceChange.reservations);
    assert.equal(speechCalls,0);assert.equal(videoCalls,0,'configuration changes must not dispatch paid generation');
    await call('PUT','/api/v1/fission-pipeline/video-config',{durationSeconds:5,size:'720x1280'});
    const videoConfigId=(await query("SELECT config_id FROM enterprise_ai_bindings WHERE organization_id=$1 AND capability='video_generation'",[org]))!.rows[0].config_id;
    await query('INSERT INTO enterprise_ai_config_versions(config_id,revision,model,secret) SELECT id,2,model,secret FROM enterprise_ai_configs WHERE id=$1',[videoConfigId]);
    await query('UPDATE enterprise_ai_configs SET revision=2,runtime_revision=2 WHERE id=$1',[videoConfigId]);
    await call('POST',path+'/commit',{operationId:generate.operationId},409);
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,beforeVoiceChange.tasks);
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,beforeVoiceChange.reservations);
    assert.equal(speechCalls,0);assert.equal(videoCalls,0,'enterprise runtime revision changes invalidate subscription authorization');
    await query('UPDATE enterprise_ai_configs SET revision=1,runtime_revision=1 WHERE id=$1',[videoConfigId]);
    await query("UPDATE platform_ai_capabilities SET voice=$1 WHERE capability='speech'",[confirmedVoice]);
    await call('POST', path + '/commit', { operationId: generate.operationId }); await drain();
    assert.equal(batch.completed, 2, JSON.stringify(batch.items[0].tasks)); assert.equal(videoCalls, 2); assert.equal(scriptCalls, resumedScriptCalls);
    assert.equal(batch.status, 'completed');
    const history=await call('GET','/api/v1/creation-history');
    assert.equal(history.items.find((entry:any)=>entry.id===batch.id)?.status,'completed');
    const attempts=await call('GET',path+'/history');
    assert.ok(attempts.total>batch.items[0].tasks.length,'all failed attempts remain accessible');
    assert.equal(batch.items[0].outputs.length,2,'all successful output records remain associated');
    assert.deepEqual(batch.items[0].outputs.map((v:any)=>v.variant).sort(),[1,2]);
    const taskCount=(await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n;
    const reservationCount=(await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n;
    const copyKey=randomUUID();
    const copied=await call('POST',path+'/copy',{requestKey:copyKey});
    assert.equal((await call('POST',path+'/copy',{requestKey:copyKey})).id,copied.id,'copy requests are idempotent');
    assert.notEqual(copied.id,batch.id);assert.equal(copied.copiedFromBatchId,batch.id);
    assert.equal(copied.items[0].storyboardConfirmed,false,'a new creative needs manual approval');
    assert.ok(copied.items[0].storyboardToken,'valid upstream scripts are reused');
    assert.deepEqual(copied.items[0].draft.storyboardOutput,batch.items[0].draft.storyboardOutput);
    assert.equal(copied.completed,0);assert.equal(copied.items[0].outputs.length,0,'old output ownership is not forged');
    assert.ok(copied.items[0].tasks.every((task:any)=>task.stage!=='generate'&&task.status==='succeeded'));
    const copiedPath='/api/v1/fission-batches/'+copied.id;
    const copiedHistory=await call('GET',copiedPath+'/history');
    assert.ok(copiedHistory.items.every((attempt:any)=>attempt.reused));
    assert.equal((await call('POST',copiedPath+'/plan',{stage:'generate',itemIds:[copied.items[0].id],requestKey:randomUUID()})).specs.length,0);
    const approved=await call('POST',copiedPath+'/confirm-storyboard',{itemId:copied.items[0].id,token:copied.items[0].storyboardToken});
    assert.equal(approved.items[0].storyboardConfirmed,true);
    const copiedPlan=await call('POST',copiedPath+'/plan',{stage:'generate',itemIds:[copied.items[0].id],requestKey:randomUUID()});
    assert.equal(copiedPlan.total,1,'subscription accounts are not capped by retired trial video counts');
    assert.equal(copiedPlan.maxCredits,0,'platform service does not quote retired credit charges');
    assert.equal(copiedPlan.costBreakdown.upstreamBilling,'enterprise-key','new provider calls still require a separate approval');
    assert.ok(copiedPlan.specs.every((spec:any)=>spec.quote.required===true&&spec.quote.maxCredits===0),'subscription authorization remains required even with zero platform credits');
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,taskCount,'read and reuse never launch generation');
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,reservationCount,'copy does not create billing reservations');
    assert.equal((await call('GET',path)).completed,2,'original creative remains untouched');
    const videosBefore=videoCalls,ttsBefore=speechCalls;
    await call('POST',copiedPath+'/commit',{operationId:copiedPlan.operationId});await drain();
    const completedCopy=await call('GET',copiedPath);assert.equal(completedCopy.completed,2,JSON.stringify(completedCopy.items[0].tasks));
    assert.equal(videoCalls,videosBefore+2,'copy submits new clips only after separate approval');
    assert.equal(speechCalls,ttsBefore,'native audio never silently falls back to independent TTS');
    const retryCopy=await call('POST',copiedPath+'/plan',{stage:'retry',itemIds:[copied.items[0].id],requestKey:randomUUID()});assert.equal(retryCopy.specs.length,0,'completed copies cannot be regenerated through retry');
    const converted = await prepareProductReference(mainImage, '720x1280');
    assert.ok(videoRequests.every(body => body.includes('name="input_reference"') && body.includes(converted)), 'video provider receives the main image as its reference');
    assert.ok(imageDownloads.length && imageDownloads.every(url => url === mainUrl), 'only the associated product main image is read');

    const other = randomUUID();
    await query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)', [other, workspace, product, asset, 'Other reference']);
    let reviewBatch = await call('POST', '/api/v1/fission-batches', { sourceIds: [source, other], requestKey: randomUUID() });
    const reviewPath = '/api/v1/fission-batches/' + reviewBatch.id;
    const [firstItem, secondItem] = reviewBatch.items.map((item: any) => item.id);
    for(const itemId of [firstItem,secondItem])await saveBrief(reviewBatch.id,itemId,initialBrief);
    reviewBatch=await call('GET',reviewPath);
    const reviewPlan = (stage: string, itemIds = [firstItem, secondItem]) => call('POST', reviewPath + '/plan', { stage, itemIds, requestKey: randomUUID() });
    const updateRequired = (facts: string[]) => call('PATCH', reviewPath + '/items/' + firstItem, {
      revision: reviewBatch.items.find((item: any) => item.id === firstItem).revision, draft: { requiredFacts: facts },
    });
    reviewBatch = await updateRequired(['杯身为不锈钢']);
    const initial = await reviewPlan('create');
    assert.equal(initial.specs.length, 4);
    await call('POST', reviewPath + '/commit', { operationId: initial.operationId }); await drain();
    reviewBatch = await call('GET', reviewPath);
    const waiting = reviewBatch.items.find((item: any) => item.id === firstItem);
    const waitingTask = waiting.tasks.find((t: any) => t.stage === 'storyboard');
    assert.equal(waiting.state, 'failed');
    assert.equal(waitingTask.status, 'failed');
    assert.equal(waitingTask.errorCode, 'FISSION_FACT_CHECK_FAILED', 'objective requirements are checked semantically by the auditor, not rejected by literal matching');
    assert.deepEqual(waiting.draft.requiredFacts, ['杯身为不锈钢']);
    assert.ok(reviewBatch.items.find((item: any) => item.id === secondItem).storyboardToken, 'the other item must finish');
    assert.equal((await reviewPlan('generate', [firstItem])).specs.length, 0, 'fact rejection cannot proceed to video generation');
    await call('POST', '/api/v1/generation-tasks/' + waitingTask.id + '/retry', {}, 409);
    await call('POST', '/api/v1/generation-tasks', { type:'product-video', idempotencyKey:randomUUID(), parameters:{ workflowVersion:2, renderMode:'ai-original' } }, 409);
    const briefBeforeReview = await call('GET', ownedBriefPath(reviewBatch.id,firstItem));
    await saveBrief(reviewBatch.id,firstItem,{facts:[...briefBeforeReview.facts,'杯身为不锈钢']});
    const savedCalls = { reference: referenceCalls, script: scriptCalls, audits: audits.length };
    const resume = await reviewPlan('create', [firstItem]);
    assert.equal(resume.specs.length, 1, 'resume schedules the script only');
    writeUnsupportedClaim = true;
    await call('POST', reviewPath + '/commit', { operationId: resume.operationId });
    await call('POST', reviewPath + '/commit', { operationId: resume.operationId }); await drain();
    reviewBatch = await call('GET', reviewPath);
    const resumed = reviewBatch.items.find((item: any) => item.id === firstItem);
    assert.ok(resumed.storyboardToken, JSON.stringify(resumed.tasks));
    assert.equal(referenceCalls, savedCalls.reference);
    assert.equal(scriptCalls, savedCalls.script + 2, 'one bounded rewrite after audit rejection');
    assert.deepEqual(audits.slice(savedCalls.audits).map(audit => audit.required), [['杯身为不锈钢'], ['杯身为不锈钢']]);
    assert.ok(!JSON.stringify(resumed.draft.storyboardOutput).includes('永久保温'));
    assert.equal((await reviewPlan('generate', [firstItem])).specs.length, 0, 'audit does not replace human approval');
    await call('POST', reviewPath + '/confirm-storyboard', { itemId:firstItem, token:resumed.storyboardToken });
    const renderReview = await reviewPlan('generate', [firstItem]);
    assert.equal(renderReview.specs.length, 1);
    failVideoDownload = true;
    await call('POST', reviewPath + '/commit', { operationId: renderReview.operationId }); await drain();
    reviewBatch = await call('GET', reviewPath);
    assert.equal(reviewBatch.items.find((item: any) => item.id === firstItem).tasks.find((t: any) => t.stage === 'generate')?.status, 'failed');
    const availableRetry=await reviewPlan('retry',[firstItem]);
    assert.equal(availableRetry.specs.length,1,JSON.stringify(availableRetry.skipped));
    const failedRender=reviewBatch.items.find((item:any)=>item.id===firstItem).tasks.find((task:any)=>task.stage==='generate');
    const frozenRender=(await query('SELECT input_snapshot FROM generation_tasks WHERE id=$1',[failedRender.id]))!.rows[0].input_snapshot;
    if(process.env.FISSION_SPEND_RECOVERY_FIXTURE==='1'){
      // Reconstitute a budgeted stopped-task fixture; do not dispatch it or claim its earlier calls were cash-accounted.
      const admin=randomUUID(),evidence='a'.repeat(64);
      await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Recovery budget admin')",[admin,admin+'@fixture.invalid']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[admin,workspace]);
      const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'1',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:evidence,enabled:true});
      await query("UPDATE generation_tasks SET status='queued' WHERE id=$1",[failedRender.id]);
      const budget=await authorizeFissionTaskBudget({workspaceId:workspace,taskId:failedRender.id,actorId:admin,accountId:account.id,limit:'0.4',evidenceSha256:evidence});
      await query("UPDATE generation_tasks SET status='cancelled',error_code='REFERENCE_DEPENDENCY_FAILED' WHERE id=$1",[failedRender.id]);
      const copiedRetry=await reviewPlan('retry',[firstItem]);assert.equal(copiedRetry.specs.length,1);assert.equal(copiedRetry.specs[0].reuseReservation,false);
      const before=[referenceCalls,scriptCalls,speechCalls,videoCalls];
      const committed=await call('POST',reviewPath+'/commit',{operationId:copiedRetry.operationId});
      const next=committed.items.find((item:any)=>item.id===firstItem).tasks.find((task:any)=>task.stage==='generate');
      assert.notEqual(next.id,failedRender.id);assert.equal(next.status,'queued');
      assert.equal((await query('SELECT budget_id FROM fission_spend_task_links WHERE task_id=$1',[next.id]))!.rows[0].budget_id,budget);
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_spend_budgets WHERE root_task_id=$1',[next.id]))!.rows[0].n,0);
      assert.deepEqual((await query('SELECT input_snapshot FROM generation_tasks WHERE id=$1',[next.id]))!.rows[0].input_snapshot,frozenRender);
      const paid=(await query('SELECT a.spend_origin_attempt_id,a.provider_job_id FROM original_shot_attempts a JOIN fission_original_shots s ON s.current_attempt_id=a.id WHERE s.task_id=$1',[next.id]))!.rows;
      assert.ok(paid.length>0&&paid.every(row=>row.spend_origin_attempt_id&&row.provider_job_id));
      assert.deepEqual([referenceCalls,scriptCalls,speechCalls,videoCalls],before,'retry commit never dispatches models');
      return;
    }
    await saveBrief(reviewBatch.id,firstItem,{facts:briefBeforeReview.facts});
    const staleRetry = await reviewPlan('retry', [firstItem]);
    assert.equal(staleRetry.specs.length,1,'paid video recovery uses its immutable input snapshot, not the changed live brief');
    assert.equal(staleRetry.specs[0].retryTaskId,failedRender.id);
    assert.equal((await reviewPlan('generate',[firstItem])).specs.length,0,'live brief changes do not authorize new video creation');
    const submittedBeforeRecovery=videoCalls;
    const providerJobsBeforeRecovery=(await query('SELECT provider_job_id FROM fission_original_shots WHERE task_id=$1 ORDER BY variant_index,shot_index',[failedRender.id]))!.rows;
    assert.ok(providerJobsBeforeRecovery.length>0&&providerJobsBeforeRecovery.every(row=>row.provider_job_id));
    failVideoDownload=false;
    await call('POST',reviewPath+'/commit',{operationId:staleRetry.operationId});await drain();
    const recovered=(await call('GET',reviewPath)).items.find((item:any)=>item.id===firstItem);
    assert.equal(recovered.tasks.find((task:any)=>task.id===failedRender.id)?.status,'succeeded',JSON.stringify(recovered.tasks));
    assert.equal(videoCalls,submittedBeforeRecovery,'recovering an already submitted clip must never create a new paid job');
    assert.deepEqual((await query('SELECT input_snapshot FROM generation_tasks WHERE id=$1',[failedRender.id]))!.rows[0].input_snapshot,frozenRender);
    assert.deepEqual((await query('SELECT provider_job_id FROM fission_original_shots WHERE task_id=$1 ORDER BY variant_index,shot_index',[failedRender.id]))!.rows,providerJobsBeforeRecovery);
    const uploads = await saveBrief(reviewBatch.id,secondItem,{imageAssetIds:[picture]});
    assert.deepEqual(uploads.imageAssetIds,[picture]);
    const retryAudit = await reviewPlan('create',[secondItem]);
    assert.equal(retryAudit.specs.length,1);
    const before = { script:scriptCalls, reference:referenceCalls };
    failAudit=true;
    await call('POST',reviewPath+'/commit',{operationId:retryAudit.operationId});await drain();
    reviewBatch=await call('GET',reviewPath);
    const auditFailed=reviewBatch.items.find((item:any)=>item.id===secondItem)?.tasks.find((t:any)=>t.stage==='storyboard');
    assert.equal(auditFailed?.errorCode,'FISSION_FACT_CHECK_UNAVAILABLE');
    assert.equal(reviewBatch.items.find((item:any)=>item.id===secondItem)?.storyboardToken,null);
    const uploadDataUrl=`data:image/png;base64,${image.toString('base64')}`;
    assert.deepEqual(scriptRequests.at(-1),[uploadDataUrl]);assert.deepEqual(auditImages.at(-1),[uploadDataUrl]);
    failAudit=false;
    const retryAuditOnly=await reviewPlan('retry',[secondItem]);assert.equal(retryAuditOnly.specs.length,1);
    await call('POST',reviewPath+'/commit',{operationId:retryAuditOnly.operationId});await drain();
    assert.equal(scriptCalls,before.script+1,'only the audit is re-run');
    assert.equal(referenceCalls,before.reference);
    const second=(await call('GET',reviewPath)).items.find((item:any)=>item.id===secondItem);
    assert.ok(second.storyboardToken);
    const pictureKey=[...objects].find(([,bytes])=>bytes.equals(image))?.[0];
    assert.ok(pictureKey);
    objects.set(pictureKey,mainImage);
    await call('POST',reviewPath+'/confirm-storyboard',{itemId:secondItem,token:second.storyboardToken},409);
    assert.equal((await call('GET',reviewPath)).items.find((item:any)=>item.id===secondItem).storyboardToken,null,'changed image bytes under the same reference invalidate the script');
    assert.equal((await reviewPlan('create',[secondItem])).specs.length,1,'regeneration remains available and reuses the reference video');
    // Reproduce a saved failed script whose product brief is confirmed again.
    await query("UPDATE generation_tasks SET status='failed',error_code='FISSION_FACT_CHECK_UNAVAILABLE' WHERE id=$1",[auditFailed.id]);
    const refreshedBrief=await saveBrief(reviewBatch.id,secondItem,{imageAssetIds:[picture]});
    const callsBeforeStaleRetry=[scriptCalls,referenceCalls,videoCalls];
    const staleScriptRetry=await reviewPlan('retry',[secondItem]);
    assert.equal(staleScriptRetry.specs.length,0);
    assert.equal(staleScriptRetry.skipped[0].recoveryStage,'create');
    const freshScriptPlan=await reviewPlan('create',[secondItem]);
    assert.equal(freshScriptPlan.specs.length,1);
    assert.equal(freshScriptPlan.specs[0].stage,'storyboard');
    assert.equal(freshScriptPlan.specs[0].body.parameters.productBriefRevision,refreshedBrief.revision);
    assert.equal(freshScriptPlan.specs[0].retryTaskId,undefined,'do not resume an outdated script checkpoint');
    assert.deepEqual([scriptCalls,referenceCalls,videoCalls],callsBeforeStaleRetry,'planning recovery does not submit models');
    assert.ok([...objects.keys()].every(key => !key.includes('/generation-preflight/')), 'storage probes must clean up their fixture objects');
  } finally {
    await app.close(); provider.closeAllConnections(); await new Promise<void>(r => provider.close(() => r()));
    Object.assign(storage, saved); await dispose();
    globalThis.fetch=originalFetch;
    rmSync(fixtureDir,{recursive:true,force:true});
    if (adaptationSetting === undefined) delete process.env.REFERENCE_ADAPTATION_ENABLED; else process.env.REFERENCE_ADAPTATION_ENABLED = adaptationSetting;
    if(draftSetting===undefined)delete process.env.DRAFT_FIRST_ENABLED;else process.env.DRAFT_FIRST_ENABLED=draftSetting;
    if (redis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = redis;
  }
});
