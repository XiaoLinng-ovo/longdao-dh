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
import { referenceAnalysisPolicy } from '../apps/server/src/infrastructure/reference-analysis-policy.ts';
import { authorizeReferenceVideo, readReferenceVideoSnapshot } from '../apps/server/src/modules/reference-video-settings.ts';
import { authorizeFissionSpendAccount,authorizeFissionTaskBudget,readFissionSpendBudget } from '../apps/server/src/modules/fission-spend-commitments.ts';
import { authorizeFissionChatSpend } from '../apps/server/src/modules/fission-chat-spend-dispatch.ts';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('reference analysis: audio degradation, checkpoint reuse, single vision attempt and bounded recovery', {
  skip: !process.env.DATABASE_URL, timeout: 120000,
}, async t => {
  const dispose = await billingTestDatabase();
  const previousSearchEnabled=process.env.DOUBAO_SEARCH_ENABLED;
  process.env.DOUBAO_SEARCH_ENABLED='false';
  const storage = getObjectStorage();
  const saved = { isConfigured: storage.isConfigured, readObject: storage.readObject, putObject: storage.putObject };
  const objects = new Map<string, Buffer>();
  storage.isConfigured = () => true;
  storage.readObject = async (_bucket, key) => { const bytes = objects.get(key); assert.ok(bytes); return bytes; };
  storage.putObject = async p => { const bytes = Buffer.from(p.body); objects.set(p.objectKey, bytes); return { bucket: 'fixture', objectKey: p.objectKey, byteSize: bytes.length }; };
  let asrCalls = 0, proofreadCalls = 0, failProofread = false, uncertain = true, failVision = true, noSpeech = false;
  let rangeOnly = false, missingAnalysis = false;
  let loseVision = false;
  const visionRequests: string[] = [];
  let ocrCalls=0;const proofreadRequests:string[]=[];
  let recoveryMode:''|'corrected'|'unchanged'|'partial'='';
  let reviewMode:''|'success'|'lookup-lost'|'model-lost'|'malformed'='',lookupCalls=0;
  const recoveryOriginal='这个水杯容亮五百毫升',recoveryCorrected='这个水杯容量五百毫升';
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    let output: unknown;
    if(req.url==='/v1/models')output={data:[{id:'rapidocr-zh',capability:'subtitle-ocr'},...(recoveryMode?[{id:'faster-whisper-small',owned_by:'local',capability:'transcription',fallback_for:'faster-whisper-large-v3-turbo',revision:'a'.repeat(64)}]:[])]};
    else if(req.url==='/v1/video/subtitles'){
      ocrCalls++;assert.match(String(req.headers['x-idempotency-key']),/^[a-f0-9]{64}$/);
      output={duration:5,model:'rapidocr-zh',segments:[{start:0,end:2,text:'画面包装文字',confidence:.95}],coverage:{version:1,complete:true,processedSeconds:5,sampleInterval:.5,sampleCount:10,region:'lower-40-93-percent'}};
    } else if(req.url==='/v1/responses'){
      lookupCalls++;if(reviewMode==='lookup-lost'){res.destroy();return;}
      output={output:[{type:'web_search_tool_result',content:[{url:'https://fixture.invalid/source',title:'Fixture source'}]},
        {type:'message',content:[{type:'output_text',text:JSON.stringify({references:[{url:'https://fixture.invalid/source',title:'Fixture source',summary:'当前资料只确认商品名称，不证明规格或价格'}]})}]}]};
    } else if (req.url === '/v1/audio/transcriptions') {
      if(recoveryMode){
        asrCalls++;
        const secondary=Buffer.concat(chunks).toString().includes('faster-whisper-small');
        const initial=asrCalls===1;
        const text=initial&&recoveryMode!=='unchanged'?recoveryOriginal:recoveryCorrected;
        const segment={start:.2,end:3.5,text,words:[{word:text,start:.2,end:3.5,probability:secondary?.99:.5}]};
        output={segments:initial&&recoveryMode==='partial'?[segment,{start:3.6,end:4.5,text:'原音仍有疑点'}]:[segment]};
        res.setHeader('content-type','application/json');res.end(JSON.stringify(output));return;
      }
      if (noSpeech) { asrCalls++; res.writeHead(422, { 'content-type': 'application/json' }).end(JSON.stringify({ detail: '未检测到可识别口播，请确认原片有清晰人声' })); return; }
      asrCalls++; output = { segments: [{ start: 0.2, end: 3.5, text: '这个水杯容量五百毫升' }] };
    } else if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (body.model.startsWith('proofread-')) {
        proofreadRequests.push(JSON.stringify(body.messages));
        proofreadCalls++;
        if(reviewMode==='model-lost'){res.destroy();return;}
        if(reviewMode==='malformed'){res.end(JSON.stringify({choices:[{message:{content:'{}'}}]}));return;}
        if (failProofread) { res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] })); return; }
        output = { corrections: [], issues: recoveryMode?(JSON.stringify(body.messages).includes('acousticObservations')?[]:[{index:0,message:'识别疑点',kind:'recognition'},...(recoveryMode==='partial'?[{index:1,message:'另一段未确认',kind:'recognition'}]:[])]):uncertain ? [{ index: 0, message: '原音不清晰' }] : [] };
      } else {
        visionRequests.push(JSON.stringify(body.messages));
        if(loseVision){res.destroy();return;}
        if (failVision) { res.writeHead(503).end('{"error":{"message":"fixture busy"}}'); return; }
        output = { scene: 'A green reference scene', shots: [{ sourceStartSeconds: 0, sourceEndSeconds: 5,
          visual: 'Green background', voiceover: '这个水杯容量五百毫升', sellingPoint: 'Original claim, not verified product fact' }],
          creativeMethod: { hookPattern: 'Question', pacing: 'Sampled only', demonstration: 'Product detail', conversion: 'Specifications',
            reusableTechniques: ['Close up'], avoidCopying: ['Original setting'] } };
        if (rangeOnly) output = { scene: 'Green scene', shots: [{ timeRange: '0.079-1.190秒', visual: 'Green background', voiceover: '' }] };
        if (missingAnalysis) output = {};
        if(JSON.stringify(body.messages).includes('reference-narrative-fusion'))output={version:1,summary:'实物提问承接规格展示',
          stages:[{title:'规格展示',description:'由口播承接实物观察，采样外保持未知',start:0,end:5,evidenceRefs:['window-1']}],
          creativeMethod:{hookPattern:'提问',pacing:'自然展示',demonstration:'实物',conversion:'了解规格',reusableTechniques:['特写'],avoidCopying:['原台词']},limitations:['静帧不能证明完整运镜']};
      }
      output = { choices: [{ message: { content: JSON.stringify(output) } }] };
    } else { res.writeHead(404).end(); return; }
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(output));
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (provider.address() as { port: number }).port;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url:Parameters<typeof fetch>[0], options?:RequestInit) => {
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
    await t.test('v3 worker completes evidence, persists window coverage and passes its quality gate',async()=>{
      const legacyTask=task;
      uncertain=false;failVision=false;
      task=(await query("INSERT INTO generation_tasks(workspace_id,product_id,video_id,task_type,status,parameters,idempotency_key,created_by) SELECT workspace_id,product_id,video_id,task_type,'queued',parameters||$3::jsonb,$2,created_by FROM generation_tasks WHERE id=$1 RETURNING id",[legacyTask,randomUUID(),JSON.stringify({analysisPipelineVersion:3,analysisLimits:referenceAnalysisPolicy,understandingVersion:1,referenceSubtitleVersion:1,referenceEmbeddedSubtitleVersion:1})]))!.rows[0].id;
      await run();const state=await row();
      assert.equal(state.status,'succeeded',JSON.stringify(state));
      assert.equal(state.provider_result.metadata.referenceQuality.status,'passed');
      assert.equal(state.provider_result.metadata.visualCoverage.windows.length,1);
      assert.equal(state.provider_result.metadata.analysisEvidence.frames.length,9);
      assert.equal(state.provider_result.metadata.analysisEvidence.transcript.segments[0].text,'这个水杯容量五百毫升');
      assert.equal(state.provider_result.outputReferences.structured.narrativeUnderstanding.version,1);
      assert.equal(ocrCalls,1);assert.equal(state.provider_result.metadata.analysisEvidence.subtitleEvidence.status,'available');
      assert.equal(state.provider_result.metadata.analysisEvidence.subtitleEvidence.embeddedTrack.status,'no-track');
      assert.ok(proofreadRequests[0].includes('embedded-track'));assert.ok(visionRequests[0].includes('embedded-track'));
      assert.ok(proofreadRequests[0].includes('画面包装文字'));assert.ok(visionRequests[0].includes('画面包装文字'));
      assert.equal((await query("SELECT attempts FROM reference_analysis_chunks WHERE kind='ocr' AND run_id=(SELECT id FROM reference_analysis_runs WHERE task_id=$1)",[task]))!.rows[0].attempts,1);
      task=legacyTask;uncertain=true;failVision=true;
      asrCalls=0;proofreadCalls=0;visionRequests.length=0;
    });

    await t.test('worker reviews corrected and unchanged acoustic evidence but retains unresolved segments',async()=>{
      const legacyTask=task;
      try{
        await query("UPDATE platform_ai_capabilities SET model='faster-whisper-large-v3-turbo' WHERE capability='transcription'");
        failVision=false;uncertain=false;
        for(const variant of ['corrected','unchanged','partial'] as const){
          recoveryMode=variant;asrCalls=0;proofreadCalls=0;visionRequests.length=0;
          task=(await query("INSERT INTO generation_tasks(workspace_id,product_id,video_id,task_type,status,parameters,idempotency_key,created_by) SELECT workspace_id,product_id,video_id,task_type,'queued',parameters||$3::jsonb,$2,created_by FROM generation_tasks WHERE id=$1 RETURNING id",[legacyTask,randomUUID(),JSON.stringify({analysisPipelineVersion:3,analysisLimits:referenceAnalysisPolicy,understandingVersion:1,referenceSecondaryAsrVersion:1,referenceProofreadJournalVersion:1})]))!.rows[0].id;
          await run();const state=await row();assert.equal(state.status,'succeeded',JSON.stringify(state));
          assert.equal(proofreadCalls,2);assert.equal(asrCalls,variant==='partial'?5:3);
          assert.ok(proofreadRequests.at(-1)?.includes('acousticObservations'));
          if(variant==='partial'){
            assert.equal(state.error_code,null);assert.ok(visionRequests.length>0,'remaining speech doubts must not stop visual understanding');
            assert.equal(state.provider_result.metadata.referenceQuality.status,'warning');
            assert.equal(state.provider_result.metadata.analysisEvidence.referenceCoverage.omittedSegments,1);
          }else assert.equal(state.provider_result.metadata.analysisEvidence.transcript.segments[0].text,recoveryCorrected);
          const beforeAsr=asrCalls,beforeProofread=proofreadCalls,beforeVision=visionRequests.length;
          await retry();await run();const resumed=await row();assert.equal(resumed.status,state.status,JSON.stringify(resumed));
          assert.equal(asrCalls,beforeAsr);assert.equal(proofreadCalls,beforeProofread);assert.equal(visionRequests.length,beforeVision);
          assert.equal(resumed.provider_result.metadata.proofreadReused,true);assert.equal(resumed.provider_result.metadata.repairedProofreadReused,true);
        }
      }finally{
        await query("UPDATE platform_ai_capabilities SET model='asr-fixture' WHERE capability='transcription'");
        task=legacyTask;recoveryMode='';uncertain=true;failVision=true;asrCalls=0;proofreadCalls=0;visionRequests.length=0;
      }
    });
    await t.test('actual worker reuses lost proofread checkpoints and never repeats uncertain lookup or model POSTs',async()=>{
      const legacyTask=task,keys=['DOUBAO_SEARCH_ENABLED','DOUBAO_SEARCH_BASE_URL','DOUBAO_SEARCH_API_KEY','DOUBAO_SEARCH_MODEL','DOUBAO_SEARCH_ENDPOINT'];
      const environment=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
      try{
        failVision=false;uncertain=false;
        Object.assign(process.env,{DOUBAO_SEARCH_BASE_URL:base+'/v1',DOUBAO_SEARCH_API_KEY:'fixture-only',DOUBAO_SEARCH_MODEL:'fixture-search',DOUBAO_SEARCH_ENDPOINT:'/responses'});
        for(const variant of ['success','lookup-lost','model-lost','malformed'] as const){
          reviewMode=variant;lookupCalls=0;asrCalls=0;proofreadCalls=0;visionRequests.length=0;process.env.DOUBAO_SEARCH_ENABLED=variant==='model-lost'?'false':'true';
          task=(await query("INSERT INTO generation_tasks(workspace_id,product_id,video_id,task_type,status,parameters,idempotency_key,created_by) SELECT workspace_id,product_id,video_id,task_type,'queued',parameters||$3::jsonb,$2,created_by FROM generation_tasks WHERE id=$1 RETURNING id",[legacyTask,randomUUID(),JSON.stringify({analysisPipelineVersion:3,analysisLimits:referenceAnalysisPolicy,understandingVersion:1,referenceProofreadJournalVersion:1})]))!.rows[0].id;
          await run();const initial=await row();assert.equal(initial.status,['success','malformed'].includes(variant)?'succeeded':'failed',JSON.stringify(initial));
          const expectedProofread=variant==='lookup-lost'?0:1;assert.equal(proofreadCalls,expectedProofread);assert.equal(lookupCalls,variant==='model-lost'?0:1);
          if(variant==='success'){
            const saved=(await query('SELECT phase,stage,status FROM reference_review_requests WHERE task_id=$1 ORDER BY stage',[task]))!.rows;
            assert.deepEqual(saved,[{phase:'initial',stage:'lookup',status:'succeeded'},{phase:'initial',stage:'model',status:'succeeded'}]);
            await query("UPDATE generation_tasks SET provider_result=jsonb_set(provider_result,'{metadata}',(provider_result->'metadata')-'proofreadCheckpoint') WHERE id=$1",[task]);
          }else if(variant==='malformed'){
            assert.ok(visionRequests.length>0,'unavailable proofreading must not stop visual understanding');
            assert.equal(initial.provider_result.metadata.referenceQuality.status,'warning');
          }else{
            assert.equal(visionRequests.length,0);assert.equal(initial.error_code,variant==='lookup-lost'?'REFERENCE_LOOKUP_EXECUTION_UNKNOWN':'REFERENCE_REVIEW_EXECUTION_UNKNOWN');
          }
          const beforeVision=visionRequests.length,beforeLookup=lookupCalls;await retry();await run();const resumed=await row();assert.equal(resumed.status,initial.status,JSON.stringify(resumed));
          assert.equal(asrCalls,1);assert.equal(proofreadCalls,expectedProofread);assert.equal(lookupCalls,beforeLookup);assert.equal(visionRequests.length,beforeVision);
        }
      }finally{
        for(const key of keys){if(environment[key]===undefined)delete process.env[key];else process.env[key]=environment[key];}
        task=legacyTask;reviewMode='';failVision=true;uncertain=true;asrCalls=0;proofreadCalls=0;visionRequests.length=0;
      }
    });
    await t.test('verified native silence completes the actual worker without ASR or proofreading',async()=>{
      const originalTask=task,beforeAsr=asrCalls,beforeProofread=proofreadCalls,directory=mkdtempSync(join(tmpdir(),'silent-reference-worker-'));
      try{
        const file=join(directory,'source.mov');execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=green:s=64x64:r=24:d=5','-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','pcm_s16le',file],{windowsHide:true,timeout:20000});
        const silent=readFileSync(file),silentAsset=randomUUID(),silentVideo=randomUUID();objects.set('silent-reference.mov',silent);
        await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','silent-reference.mov','video','video/quicktime',$3,'ready')",[silentAsset,workspace,silent.length]);
        await query("INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,'Silent fixture')",[silentVideo,workspace,product,silentAsset]);
        task=(await query("INSERT INTO generation_tasks(workspace_id,product_id,video_id,task_type,status,parameters,idempotency_key,created_by) VALUES($1,$2,$3,'frame-analysis','queued',$4::jsonb,$5,$6) RETURNING id",[workspace,product,silentVideo,JSON.stringify({workflowVersion:2,renderMode:'ai-original',analysisBasis:'video-frames',transcribeAudio:true,sourceAssetId:silentAsset,analysisPipelineVersion:3,analysisLimits:referenceAnalysisPolicy,referenceNativeSilenceVersion:1,referenceModelJournalVersion:1,referenceSamplingVersion:2,referenceMotionVersion:1}),randomUUID(),user]))!.rows[0].id;
        uncertain=false;failVision=false;await run();const state=await row();assert.equal(state.status,'succeeded',JSON.stringify(state));
        assert.equal(state.provider_result.metadata.referenceQuality.status,'passed');assert.equal(state.provider_result.metadata.analysisEvidence.noSpeechReason,'verified-digital-silence');assert.equal(state.provider_result.metadata.analysisEvidence.transcript,undefined);assert.equal(asrCalls,beforeAsr);assert.equal(proofreadCalls,beforeProofread);
        assert.equal(state.provider_result.metadata.frameCheckpoint.motionSurvey.frames,40);assert.equal(state.provider_result.metadata.frameCheckpoint.motionSurvey.bins.length,5);assert.ok(visionRequests.some(body=>body.includes('motionMeasurements')));
        const motionOutput=(await query('SELECT parameters FROM generation_versions WHERE task_id=$1 ORDER BY version DESC LIMIT 1',[task]))!.rows[0].parameters.aiStructuredOutput;
        assert.equal(motionOutput.visualCoverage.continuousMotionObserved,false);assert.equal(motionOutput.visualCoverage.mode,'windowed-motion-and-scene-samples');assert.equal(motionOutput.visualCoverage.motionMeasurements.untrackablePairs,39);
      }finally{task=originalTask;uncertain=true;failVision=true;visionRequests.length=0;rmSync(directory,{recursive:true,force:true});}
    });
    await t.test('native-video actual worker preserves receipts through success, malformed results and unknown execution',async()=>{
      const legacyTask=task,beforeAsr=asrCalls,beforeProofread=proofreadCalls;
      const nativeAsset=randomUUID(),nativeVideo=randomUUID();
      const bytes=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=green:s=64x64:r=12:d=5','-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:20000,maxBuffer:1024*1024});
      objects.set('native-worker.mp4',bytes);
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','native-worker.mp4','video','video/mp4',$3,'ready')",[nativeAsset,workspace,bytes.length]);
      await query("INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,'Native fixture')",[nativeVideo,workspace,product,nativeAsset]);
      const config=(await query("SELECT config_id FROM enterprise_ai_bindings WHERE organization_id=$1 AND capability='video_analysis'",[org]))!.rows[0].config_id;
      const authorization={workspaceId:workspace,actorId:user,sourceConfigId:config,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,expectedRevision:0,enabled:true,compatibilitySha256:'a'.repeat(64),outboundAuthorizationSha256:'b'.repeat(64),validUntil:new Date(Date.now()+3600000).toISOString()};
      await authorizeReferenceVideo(authorization);
      const policy=await readReferenceVideoSnapshot(workspace);assert.ok(policy);
      const fresh=async()=>{
        task=(await query("INSERT INTO generation_tasks(workspace_id,product_id,video_id,task_type,status,parameters,idempotency_key,created_by) VALUES($1,$2,$3,'frame-analysis','queued',$4::jsonb,$5,$6) RETURNING id",[workspace,product,nativeVideo,JSON.stringify({workflowVersion:2,renderMode:'ai-original',analysisBasis:'video-frames',transcribeAudio:true,sourceAssetId:nativeAsset,analysisPipelineVersion:3,analysisLimits:referenceAnalysisPolicy,referenceModelJournalVersion:1,referenceSamplingVersion:2,referenceMotionVersion:1,referenceNativeVideoVersion:1,referenceVideoSemanticPolicy:policy}),randomUUID(),user]))!.rows[0].id;
      };
      const receipt=async()=>(await query('SELECT status FROM reference_model_requests WHERE task_id=$1',[task]))!.rows;
      try{
        uncertain=false;failVision=false;
        await fresh();let before=visionRequests.length;await run();let state=await row();
        assert.equal(state.status,'succeeded',JSON.stringify(state));assert.equal(visionRequests.length-before,1);
        assert.equal(state.provider_result.metadata.referenceQuality.status,'passed');
        assert.equal(state.provider_result.metadata.analysisEvidence.noSpeechReason,'no-audio-track');
        const structured=state.provider_result.outputReferences.structured;
        assert.equal(structured.visualCoverage.nativeVideoSupplied,true);assert.equal(structured.visualCoverage.continuousMotionObserved,false);
        assert.equal(structured.visualCoverage.videoSemantics.windows[0].endSeconds,5);
        assert.ok(visionRequests.at(-1)!.includes('video_url'));assert.ok(!JSON.stringify(state).includes('data:video/'));
        assert.deepEqual(await receipt(),[{status:'succeeded'}]);
        const frameCheckpoint=state.provider_result.metadata.frameCheckpoint;
        await retry();await run();state=await row();assert.equal(state.status,'succeeded',JSON.stringify(state));assert.equal(visionRequests.length-before,1,'whole-worker recovery must reuse paid receipt');

        await fresh();await query("UPDATE generation_tasks SET provider_result=$2::jsonb WHERE id=$1",[task,JSON.stringify({metadata:{frameCheckpoint}})]);
        before=visionRequests.length;const encoder=process.env.FFMPEG_PATH;
        try{
          process.env.FFMPEG_PATH='missing-native-worker-encoder-fixture';await run();state=await row();
          assert.equal(state.status,'failed');assert.equal(state.error_code,'REFERENCE_VIDEO_TOOL_UNAVAILABLE');assert.equal(visionRequests.length,before);assert.deepEqual(await receipt(),[],'proxy preparation is before the submission journal');
        }finally{if(encoder===undefined)delete process.env.FFMPEG_PATH;else process.env.FFMPEG_PATH=encoder;}
        await retry();await run();state=await row();assert.equal(state.status,'succeeded',JSON.stringify(state));assert.equal(visionRequests.length-before,1,'safe pre-submission failure can recover');

        await fresh();
        const cashScope={workspaceId:workspace,taskId:task,actorId:user},cashUntil=new Date(Date.now()+3600000).toISOString();
        const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:user,currency:'USD',limit:'0.2',validUntil:cashUntil,expectedRevision:0,evidenceSha256:'c'.repeat(64),enabled:true});
        await authorizeFissionTaskBudget({...cashScope,accountId:account.id,limit:'0.2',evidenceSha256:'c'.repeat(64)});
        await authorizeFissionChatSpend({...cashScope,stage:'reference-visual',capability:'video_analysis',sourceConfigId:config,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,maxRequestAmount:'0.2',costBasisSha256:'d'.repeat(64),supplierAccountSha256:'e'.repeat(64),validUntil:cashUntil});
        before=visionRequests.length;await run();state=await row();assert.equal(state.status,'succeeded',JSON.stringify(state));
        await retry();await run();assert.equal((await row()).status,'succeeded');assert.equal(visionRequests.length-before,1);
        const cash=(await query('SELECT request_key,status,reserved_amount,settled_amount FROM fission_spend_commitments WHERE task_id=$1',[task]))!.rows;
        assert.equal(cash.length,1);assert.equal(cash[0].status,'dispatching');assert.equal(cash[0].reserved_amount,'0.200000000000');assert.equal(cash[0].settled_amount,null);
        assert.equal(cash[0].request_key,(await query('SELECT id FROM reference_model_requests WHERE task_id=$1',[task]))!.rows[0].id);
        assert.equal((await readFissionSpendBudget(cashScope)).taskOccupied,'0.200000000000');

        await fresh();missingAnalysis=true;before=visionRequests.length;await run();state=await row();
        assert.equal(state.status,'failed');assert.equal(visionRequests.length-before,1);assert.deepEqual(await receipt(),[{status:'succeeded'}],'transport success is durable even when semantic validation fails');
        missingAnalysis=false;await retry();await run();state=await row();assert.equal(state.status,'failed');assert.equal(visionRequests.length-before,1,'malformed successful result must not be regenerated');

        for(const failure of ['503','disconnect']){
          await fresh();failVision=failure==='503';loseVision=failure==='disconnect';before=visionRequests.length;await run();state=await row();
          assert.equal(state.status,'failed');assert.equal(state.error_code,'REFERENCE_MODEL_EXECUTION_UNKNOWN');assert.equal(visionRequests.length-before,1);
          assert.deepEqual(await receipt(),[{status:'unknown-execution'}]);failVision=false;loseVision=false;
          await retry();await run();state=await row();assert.equal(state.status,'failed');assert.equal(visionRequests.length-before,1,'unknown execution must not resend: '+failure);
        }

        await fresh();await authorizeReferenceVideo({...authorization,expectedRevision:1,enabled:false});before=visionRequests.length;await run();state=await row();
        assert.equal(state.status,'failed');assert.equal(state.error_code,'REFERENCE_VIDEO_AUTHORIZATION_CHANGED');assert.equal(visionRequests.length,before);assert.deepEqual(await receipt(),[]);
        assert.equal(asrCalls,beforeAsr);assert.equal(proofreadCalls,beforeProofread);
      }finally{
        task=legacyTask;uncertain=true;failVision=true;loseVision=false;missingAnalysis=false;visionRequests.length=0;
      }
    });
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
    if(previousSearchEnabled===undefined)delete process.env.DOUBAO_SEARCH_ENABLED;else process.env.DOUBAO_SEARCH_ENABLED=previousSearchEnabled;
    Object.assign(storage, saved);
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await dispose();
  }
});
