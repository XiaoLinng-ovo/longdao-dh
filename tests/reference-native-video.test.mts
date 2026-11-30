import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { validateReferenceVideoPolicy, type ReferenceVideoPolicy } from '../apps/server/src/infrastructure/reference-video-policy.ts';
import { createReferenceVideoSource, validateReferenceVideoClip, validateReferenceVideoEvidence } from '../apps/server/src/infrastructure/reference-video-media.ts';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import { buildGenerationPrompt } from '../apps/server/src/infrastructure/ai-providers/prompt-builder.ts';

export const videoPolicyFixture=():ReferenceVideoPolicy=>({version:1,protocol:'dashscope-video-url-v1',workspaceId:randomUUID(),
  sourceConfigId:randomUUID(),sourceRevision:1,bindingRevision:1,enterpriseRevision:1,revision:1,sampleFps:2,proxyFps:8,
  maxClipSeconds:60,maxClipBytes:8388608,compatibilitySha256:'a'.repeat(64),outboundAuthorizationSha256:'b'.repeat(64)});
function mediaFixture(){
  const result=spawnSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-threads','1','-filter_complex_threads','1',
    '-f','lavfi','-i','color=c=red:size=160x96:rate=8:duration=2','-f','lavfi','-i','color=c=blue:size=160x96:rate=8:duration=2',
    '-f','lavfi','-i','sine=frequency=440:duration=4','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map','[v]','-map','2:a','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
    {windowsHide:true,maxBuffer:8*1024*1024});
  assert.equal(result.status,0,result.stderr?.toString());return result.stdout;
}
test('native video policy requires explicit source, enterprise revisions and exact private proxy limits',()=>{
  const policy=videoPolicyFixture();assert.equal(validateReferenceVideoPolicy(policy),policy);
  for(const change of [{sampleFps:0},{proxyFps:60},{maxClipBytes:99_999_999},{workspaceId:'global'},{sourceRevision:0},
    {bindingRevision:null},{enterpriseRevision:0},{protocol:'infer-from-model-name'},{apiKey:'secret'}])
    assert.throws(()=>validateReferenceVideoPolicy({...policy,...change}),{code:'REFERENCE_VIDEO_POLICY_INVALID'});
});
test('real silent bounded clips preserve red/blue window order, evidence and cleanup, without uploading media',async()=>{
  const policy=videoPolicyFixture(),bytes=mediaFixture(),source=await createReferenceVideoSource(bytes,policy);
  try {
    assert.ok(source.duration>=4&&source.duration<4.5);
    for(const [start,end,color]of [[0,2,'red'],[2,4,'blue']]as const){
      const clip=await source.clip(start,end);assert.equal(validateReferenceVideoClip(clip,policy),clip);
      const {dataUrl,...descriptor}=clip;
      assert.equal(validateReferenceVideoEvidence(descriptor,policy,source.sourceSha256,start,end),descriptor);
      assert.equal(clip.audioIncluded,false);assert.equal(clip.proxyFps,8);assert.equal(clip.sampleFps,2);
      const encoded=Buffer.from(dataUrl.split(',')[1],'base64');
      const decoded=spawnSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-threads','1','-i','pipe:0','-ss','0.5','-frames:v','1','-an','-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{input:encoded,windowsHide:true,maxBuffer:1024*1024});
      assert.equal(decoded.status,0,decoded.stderr?.toString());assert.equal(decoded.stdout.length,160*96*3);
      assert.ok(color==='red'?decoded.stdout[0]>200&&decoded.stdout[2]<30:decoded.stdout[2]>200&&decoded.stdout[0]<30,'correct original-video interval must be encoded');
      const probe=spawnSync(process.env.FFPROBE_PATH||'ffprobe',['-v','error','-show_streams','-of','json','pipe:0'],{input:encoded,windowsHide:true});
      assert.equal(probe.status,0);assert.ok(JSON.parse(probe.stdout.toString()).streams.every((s:{codec_type:string})=>s.codec_type==='video'));
      for(const mutation of [{...clip,dataUrl:'https://private.invalid/video.mp4'},{...clip,clipSha256:'f'.repeat(64)},
        {...clip,byteSize:clip.byteSize+1},{...clip,audioIncluded:true},{...clip,sampleFps:8},{...clip,token:'secret'}])assert.throws(()=>validateReferenceVideoClip(mutation,policy));
      assert.throws(()=>validateReferenceVideoEvidence({...descriptor,dataUrl},policy,source.sourceSha256,start,end));
      assert.throws(()=>validateReferenceVideoEvidence(descriptor,policy,'f'.repeat(64),start,end));
    }
    for(const [start,end]of [[-1,1],[0,61],[1,0],[3,5]])await assert.rejects(source.clip(start,end),{code:'REFERENCE_VIDEO_WINDOW_INVALID'});
    const running=source.clip(0,2);
    await assert.rejects(source.clip(2,4),{code:'REFERENCE_VIDEO_SOURCE_BUSY'});
    await assert.rejects(source.close(),{code:'REFERENCE_VIDEO_SOURCE_BUSY'});await running;
    const controller=new AbortController(),reason=new Error('fixture cancellation');controller.abort(reason);
    await assert.rejects(source.clip(0,2,controller.signal),error=>error===reason);
  }finally{await source.close();}
  await assert.rejects(source.clip(0,2),{code:'REFERENCE_VIDEO_WINDOW_INVALID'});
  await source.close();
  await assert.rejects(createReferenceVideoSource(Buffer.alloc(0),policy),{code:'REFERENCE_VIDEO_SOURCE_SIZE_INVALID'});
  await assert.rejects(createReferenceVideoSource(Buffer.from('not a video'),policy),{code:'REFERENCE_VIDEO_DECODE_FAILED'});
});
test('actual compatible HTTP sends authorized video_url with fps and frame anchors exactly once, preserving usage',async()=>{
  const policy=videoPolicyFixture(),source=await createReferenceVideoSource(mediaFixture(),policy),clip=await source.clip(2,4);
  await source.close();let posts=0,captured:any;
  const server=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{posts++;captured=JSON.parse(body);
    res.setHeader('content-type','application/json');res.end(JSON.stringify({id:'native-video-fixture',usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120},choices:[{message:{content:'{"scene":"fixture"}'}}]}));});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const provider=new OpenAiCompatibleProvider({baseUrl:'http://127.0.0.1:'+(server.address()as{port:number}).port,apiKey:'private-test-key',model:'explicit-video-model',nativeVideoPolicy:policy,
      identity:{sourceConfigId:policy.sourceConfigId,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,sourceName:'fixture',configUpdatedAt:new Date()}});
    const request={workspaceId:policy.workspaceId,taskId:randomUUID(),taskType:'frame-analysis',provider:'openai-compatible',model:'explicit-video-model',inputReferences:{},
      parameters:{referenceNativeVideoVersion:1,referenceVideoSemanticPolicy:policy,referenceModelRequestJournalVersion:1,videoSemanticClip:clip,
        visualFrames:[{timestampSeconds:2,dataUrl:'data:image/png;base64,fixture'}],userPrompt:'fixture'}};
    const result=await provider.generate(request);assert.equal(result.status,'succeeded');assert.equal(posts,1);
    const content=captured.messages[1].content,parts=content.filter((part:any)=>part.type==='video_url');
    assert.equal(parts.length,1);assert.deepEqual(parts[0],{type:'video_url',video_url:{url:clip.dataUrl},fps:2});
    assert.equal(content.filter((part:any)=>part.type==='image_url').length,1);assert.ok(content.some((part:any)=>part.text?.includes('startSeconds')));
    assert.equal((result.metadata?.usageObservation as any).totalTokens,120);assert.equal(result.costAmountNumber,undefined);
    for(const mutation of [{workspaceId:randomUUID()},{taskType:'storyboard'},
      {parameters:{...request.parameters,referenceNativeVideoVersion:0}},
      {parameters:{...request.parameters,referenceModelRequestJournalVersion:0}},
      {parameters:{...request.parameters,referenceVideoSemanticPolicy:{...policy,revision:2}}},
      {parameters:{...request.parameters,videoSemanticClip:{...clip,dataUrl:'https://private.invalid/video'}}}])
      await assert.rejects(provider.generate({...request,...mutation}));
    assert.equal(posts,1,'invalid or unauthorized inputs must fail before POST');
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
  const prompt=buildGenerationPrompt({taskType:'frame-analysis',parameters:{referenceNativeVideoVersion:1,videoSemanticClip:clip,
    visualFrames:[{timestampSeconds:2,dataUrl:'fixture'}],analysisEvidence:{analysisBasis:'video-frames',durationSeconds:4}}});
  assert.match(prompt.systemPrompt,/视频代理/);assert.ok(!prompt.userPrompt.includes(clip.dataUrl));assert.ok(!JSON.stringify(prompt).includes('private-test-key'));
  const fake={...clip,dataUrl:'data:video/mp4;base64,'+Buffer.from('not a video').toString('base64')};
  fake.clipSha256=createHash('sha256').update(Buffer.from('not a video')).digest('hex');fake.byteSize=11;
  assert.throws(()=>validateReferenceVideoClip(fake,policy));
});
