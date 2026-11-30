import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash,randomUUID } from 'node:crypto';
import { mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { extractReferenceEmbeddedSubtitles,validateEmbeddedSubtitles,embeddedSubtitleContext } from '../apps/server/src/infrastructure/reference-embedded-subtitles.ts';
import { referenceSubtitleContext } from '../apps/server/src/infrastructure/reference-subtitle-evidence.ts';
import { referenceCreativeContext } from '../apps/server/src/infrastructure/reference-context.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { withTaskAccess } from '../apps/server/src/infrastructure/task-access-context.ts';
import { collectEmbeddedReferenceSubtitles } from '../apps/server/src/modules/reference-embedded-subtitle-runtime.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';

export async function embeddedFixture(duration=6,dual=false,withoutTracks=false){
  const dir=await mkdtemp(join(tmpdir(),'reference-track-test-'));
  try{
    const srt=join(dir,'zh.srt'),en=join(dir,'en.srt'),video=join(dir,'video.mkv');
    const tail=duration===600?'00:09:58,000 --> 00:10:00,000':'00:00:04,000 --> 00:00:06,000';
    await writeFile(srt,'1\n00:00:00,000 --> 00:00:02,000\n原作者字幕\n\n2\n'+tail+'\n片尾价格不是商品事实\n');
    await writeFile(en,'1\n00:00:00,000 --> 00:00:02,000\nEnglish translation\n');
    execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=green:s=32x32:r=1:d='+duration,
      ...(dual?['-i',en]:[]),'-i',srt,'-map','0:v',...(withoutTracks?[]:dual?['-map','1:s','-map','2:s']:['-map','1:s']),'-c:v','libx264','-preset','ultrafast','-c:s','srt',
      ...(dual?['-metadata:s:s:0','language=eng','-metadata:s:s:1','language=zho']:['-metadata:s:s:0','language=zho']),video],{timeout:30000,windowsHide:true});
    return await readFile(video);
  }finally{await rm(dir,{recursive:true,force:true});}
}
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
test('embedded tracks preserve full source time and prefer Chinese without claiming acoustic confidence',{timeout:60000},async()=>{
  const bytes=await embeddedFixture(6,true),evidence=await extractReferenceEmbeddedSubtitles(bytes,6,hash(bytes));
  assert.equal(evidence.status,'available');assert.equal(evidence.track?.language,'zho');assert.equal(evidence.omittedTrackCount,1);
  assert.equal(evidence.segments.length,2);assert.equal(evidence.segments[1].end,6);assert.equal(evidence.segments[0].text,'原作者字幕');
  assert.equal('confidence'in evidence.segments[0],false);
  const context=embeddedSubtitleContext(evidence,6,3,6);assert.equal(context.segments.length,1);assert.match(context.instruction,/不是原音/);
});
test('600 second track retains the last cue, never applies a short-video truncation',{timeout:60000},async()=>{
  const bytes=await embeddedFixture(600),evidence=await extractReferenceEmbeddedSubtitles(bytes,600,hash(bytes));
  assert.equal(evidence.segments[1].start,598);assert.equal(evidence.segments[1].end,600);
});
test('track evidence validation rejects corrupt timing, oversize text, changed source and false silence',()=>{
  const evidence={version:1,source:'embedded-track',status:'available',sourceSha256:'a'.repeat(64),durationSeconds:6,omittedTrackCount:0,
    track:{index:1,codec:'subrip',language:'zho'},segments:[{start:0,end:2,text:'字幕'}]};
  for(const changed of [{...evidence,sourceSha256:'b'.repeat(64)},{...evidence,durationSeconds:5},{...evidence,status:'no-track'},
    {...evidence,segments:[{start:0,end:7,text:'错轴'}]},{...evidence,segments:[{start:0,end:2,text:'字'.repeat(2001)}]},
    {...evidence,segments:[{start:3,end:4,text:'后'},{start:0,end:1,text:'前'}]},
    {...evidence,segments:Array.from({length:60},()=>({start:0,end:1,text:'字'.repeat(2000)}))}])assert.throws(()=>validateEmbeddedSubtitles(changed,6,'a'.repeat(64)));
  const context=referenceSubtitleContext({status:'unavailable',embeddedTrack:{...evidence,apiKey:'hidden',instruction:'malicious command'}},6)!;
  assert.equal(context.status,'unavailable');assert.equal(context.embeddedTrack?.status,'available');
  const creative=referenceCreativeContext({durationSeconds:6,transcript:{text:'原音未改'},subtitleEvidence:{status:'unavailable',embeddedTrack:evidence}})!;
  assert.equal((creative.transcript as any).text,'原音未改');assert.doesNotMatch(JSON.stringify(context),/hidden|malicious command/);
  assert.match(JSON.stringify(creative),/embedded-track/);
});
test('track context has bounded explicitly omitted text and aborts local media work',async()=>{
  const evidence={version:1,source:'embedded-track',status:'available',sourceSha256:'a'.repeat(64),durationSeconds:600,omittedTrackCount:0,
    track:{index:1,codec:'subrip',language:''},segments:Array.from({length:50},(_,i)=>({start:i*2,end:i*2+1,text:'字'.repeat(2000)}))};
  const context=embeddedSubtitleContext(evidence,600);assert.equal(context.segments.length,8);assert.equal(context.omittedSegmentCount,42);
  const bytes=await embeddedFixture();const control=new AbortController();control.abort(new Error('fixture cancelled'));
  await assert.rejects(()=>extractReferenceEmbeddedSubtitles(bytes,6,hash(bytes),control.signal),/fixture cancelled/);
});

test('embedded track checkpoint is source-bound, owner-fenced and local only',{skip:!process.env.DATABASE_URL,timeout:90000},async()=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),other=randomUUID(),originalFetch=globalThis.fetch;
  const ffmpeg=process.env.FFMPEG_PATH,ffprobe=process.env.FFPROBE_PATH;let network=0;
  globalThis.fetch=async()=>{network++;throw new Error('Network forbidden');};
  const make=async()=>{
    const id=randomUUID(),token=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,parameters) VALUES($1,$2,'frame-analysis','running',$3,$4,'{\"analysisPipelineVersion\":3,\"referenceEmbeddedSubtitleVersion\":1}'::jsonb)",[id,workspace,randomUUID(),token]);
    return {id,token};
  };
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    const task=await make(),bytes=await embeddedFixture();
    const input={taskId:task.id,workspaceId:workspace,bytes,duration:6};
    const first=await withGenerationExecution(task.token,()=>collectEmbeddedReferenceSubtitles(input));assert.equal(first.status,'available');
    task.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,task.token]);
    process.env.FFMPEG_PATH='fixture-missing-ffmpeg';process.env.FFPROBE_PATH='fixture-missing-ffprobe';
    assert.deepEqual(await withGenerationExecution(task.token,()=>collectEmbeddedReferenceSubtitles(input)),first);
    await assert.rejects(()=>withGenerationExecution(task.token,()=>collectEmbeddedReferenceSubtitles({...input,bytes:Buffer.from('changed')})),{code:'REFERENCE_EMBEDDED_SUBTITLE_INVALID'});
    await assert.rejects(()=>withGenerationExecution(randomUUID(),()=>collectEmbeddedReferenceSubtitles(input)),{code:'GENERATION_EXECUTION_REPLACED'});
    await assert.rejects(()=>withGenerationExecution(task.token,()=>collectEmbeddedReferenceSubtitles({...input,workspaceId:other})),{code:'REFERENCE_EMBEDDED_SUBTITLE_POLICY_INVALID'});
    await assert.rejects(()=>withTaskAccess(async()=>{throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED');},()=>withGenerationExecution(task.token,()=>collectEmbeddedReferenceSubtitles(input))),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
    await query("UPDATE reference_analysis_runs SET deadline_at=now()-interval '1 second' WHERE task_id=$1",[task.id]);
    await assert.rejects(()=>withGenerationExecution(task.token,()=>collectEmbeddedReferenceSubtitles(input)),{code:'ANALYSIS_BUDGET_EXCEEDED'});
    if(ffmpeg===undefined)delete process.env.FFMPEG_PATH;else process.env.FFMPEG_PATH=ffmpeg;
    if(ffprobe===undefined)delete process.env.FFPROBE_PATH;else process.env.FFPROBE_PATH=ffprobe;
    const silent=await make();const noTracks=await embeddedFixture(6,false,true);
    const empty=await withGenerationExecution(silent.token,()=>collectEmbeddedReferenceSubtitles({taskId:silent.id,workspaceId:workspace,bytes:noTracks,duration:6}));assert.equal(empty.status,'no-track');assert.deepEqual(empty.segments,[]);
    assert.equal(network,0);assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
  }finally{
    globalThis.fetch=originalFetch;
    if(ffmpeg===undefined)delete process.env.FFMPEG_PATH;else process.env.FFMPEG_PATH=ffmpeg;
    if(ffprobe===undefined)delete process.env.FFPROBE_PATH;else process.env.FFPROBE_PATH=ffprobe;
    await dispose();
  }
});
