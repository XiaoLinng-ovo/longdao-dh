import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { outputReviewDimensions,outputReviewGroups,outputReviewFramePlan,extractOutputReviewFrames,validateOutputContentReview,decideOutputContent } from '../apps/server/src/infrastructure/output-content-review.ts';
import { outputReviewCallBudget } from '../apps/server/src/modules/output-quality-policy.ts';
import { OpenAiCompatibleProvider } from '../apps/server/src/infrastructure/ai-providers/openai-compatible.ts';
import type { OriginalTimeline } from '../apps/server/src/infrastructure/original-renderer.ts';

const timeline=[{index:1,frameTiming:{startFrame:0,endFrame:120}},{index:2,frameTiming:{startFrame:120,endFrame:240}}] as OriginalTimeline[];
const frames=outputReviewFramePlan(timeline);
const verdict=()=>({version:1,shots:timeline.map(shot=>({shotIndex:shot.index,checks:Object.fromEntries(outputReviewDimensions.map(dimension=>[dimension,
  {status:'passed',reason:'Observed fixture evidence',evidenceFrameIds:frames.filter(frame=>frame.shotIndex===shot.index).map(frame=>frame.id)}]))}))});
test('per-shot quality judgments require authentic same-shot evidence and cannot soften serious failures',()=>{
  const value=verdict();assert.equal(decideOutputContent([validateOutputContentReview(value,timeline,frames)]).decision,'qualified');
  value.shots[0].checks.camera.status='warning';assert.equal(decideOutputContent([validateOutputContentReview(value,timeline,frames)]).decision,'qualified-with-warnings');
  value.shots[1].checks.productIdentity.status='failed';assert.equal(decideOutputContent([validateOutputContentReview(value,timeline,frames)]).decision,'insufficient');
  value.shots[1].checks.productIdentity.status='warning';assert.throws(()=>validateOutputContentReview(value,timeline,frames));
  for(const mutation of [
    (v:ReturnType<typeof verdict>)=>{v.shots[0].checks.action.evidenceFrameIds=[frames[0].id,frames[0].id];},
    (v:ReturnType<typeof verdict>)=>{v.shots[0].checks.geometry.evidenceFrameIds=[frames[3].id];},
    (v:ReturnType<typeof verdict>)=>{v.shots[1].shotIndex=1;},
    (v:ReturnType<typeof verdict>)=>{v.shots[0].checks.captions.reason='';},
  ]) {const v=verdict();mutation(v);assert.throws(()=>validateOutputContentReview(v,timeline,frames));}
  const uncertain=verdict();uncertain.shots[0].checks.action.status='uncertain';assert.equal(decideOutputContent([validateOutputContentReview(uncertain,timeline,frames)]).decision,'insufficient');
});
test('frame positions and whole-task call limits are deterministic and bounded before paid video submission',()=>{
  assert.deepEqual(frames.map(frame=>frame.timestampSeconds),[.5,2.5,4.5,5.5,7.5,9.5]);
  assert.equal(outputReviewGroups([...timeline,...timeline]).length,2);
  assert.equal(outputReviewCallBudget([{shots:Array(45)}]),15);
  assert.equal(outputReviewCallBudget([{shots:Array(3)},{shots:Array(4)}]),3);
  assert.throws(()=>outputReviewCallBudget([{shots:Array(46)}]));
  assert.throws(()=>outputReviewCallBudget(Array.from({length:16},()=>({shots:[1]}))));
  assert.throws(()=>outputReviewGroups([]));
});
test('actual FFmpeg extracts all labeled candidate frames without model calls',async()=>{
  const video=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=24:d=10','-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,maxBuffer:2*1024*1024,timeout:30000});
  const extracted=await extractOutputReviewFrames(video,timeline);
  assert.equal(extracted.length,6);assert.deepEqual(extracted.map(({dataUrl,kind,...frame})=>frame),frames);
  for(const frame of extracted)assert.match(frame.dataUrl,/^data:image\/jpeg;base64,/);
});
test('review HTTP keeps product and all nine output images, while legacy caps and no-repost contract remain intact',async()=>{
  const bodies:any[]=[];let fail=false;
  const server=createServer(async(req,res)=>{const parts:Buffer[]=[];for await(const chunk of req)parts.push(Buffer.from(chunk));bodies.push(JSON.parse(Buffer.concat(parts).toString()));
    if(fail){res.writeHead(503);res.end('{}');}else res.end(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}]}));});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const provider=new OpenAiCompatibleProvider({baseUrl:'http://127.0.0.1:'+(server.address() as any).port,apiKey:'test-only',model:'fixture',maxRetries:2});
    const visualFrames=[...Array.from({length:4},()=>({kind:'product',dataUrl:'data:image/png;base64,eA=='})),...Array.from({length:9},(_,i)=>({kind:'output',id:'frame-'+i,shotIndex:Math.floor(i/3)+1,timestampSeconds:i,dataUrl:'data:image/jpeg;base64,eA=='}))];
    const input={workspaceId:'fixture',taskId:'fixture',taskType:'output-quality-review',provider:provider.name,model:'fixture',inputReferences:{},parameters:{outputReviewFramesVersion:1,visualFrames}};
    assert.equal((await provider.generate(input)).status,'succeeded');
    const parts=bodies[0].messages[1].content;assert.equal(parts.filter((part:any)=>part.type==='image_url').length,13);
    assert.ok(parts.some((part:any)=>part.text?.includes('frame-8')));
    await provider.generate({...input,taskType:'storyboard',parameters:{visualFrames}});assert.equal(bodies[1].messages[1].content.filter((part:any)=>part.type==='image_url').length,4);
    const before=bodies.length;fail=true;assert.equal((await provider.generate(input)).status,'failed');assert.equal(bodies.length,before+1);
    await assert.rejects(()=>provider.generate({...input,parameters:{outputReviewFramesVersion:1,visualFrames:[...visualFrames,visualFrames[0]]}}));
    assert.equal(bodies.length,before+1);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
