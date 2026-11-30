import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID,createHash } from 'node:crypto';
import { test } from 'node:test';
import type { OriginalRendered } from '../apps/server/src/infrastructure/original-renderer.ts';
import { repairLowOutputAudio } from '../apps/server/src/infrastructure/output-audio-repair.ts';
import { prepareOutputLocalAudio } from '../apps/server/src/modules/output-local-audio-repair.ts';
import { captureQualityResilience } from '../apps/server/src/infrastructure/quality-resilience.ts';
import { captureOutputRecoveryPolicy } from '../apps/server/src/infrastructure/output-recovery-policy.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { billingTestDatabase } from './billing-test-database.mts';

const media=(volume='.01',silent=false)=>{
  const buffer=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=24:d=5','-f','lavfi','-i',silent?'anullsrc=r=48000:cl=stereo':'sine=frequency=440:sample_rate=48000:duration=5',
    '-t','5','-af','volume='+volume,'-ar','48000','-ac','2','-c:v','libx264','-threads','1','-bf','0','-pix_fmt','yuv420p','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,maxBuffer:4*1024*1024,timeout:30000});
  return {buffer,mimeType:'video/mp4',byteSize:buffer.length,width:160,height:90,durationSeconds:5,timeline:[{index:1,frameTiming:{startFrame:0,endFrame:120}}],
    assemblyIntegrity:{sourceSha256:createHash('sha256').update(buffer).digest('hex')},audioIntegrity:{sampleCount:240000,segments:[{index:1,startSample:0,sampleCount:240000,pcmSha256:'a'.repeat(64)}]}} as OriginalRendered;
};
test('low-volume local repair changes only audio and recreates media/audio hashes; silence and normal volume never trigger repair',{timeout:60000},async()=>{
  const source=media(),fixed=await repairLowOutputAudio(source);assert.ok(fixed);
  assert.notEqual(fixed.receipt.mediaSha256,fixed.receipt.sourceSha256);assert.equal(fixed.receipt.videoUnchanged,true);
  assert.equal(fixed.media.audioIntegrity.status,'verified');assert.equal(fixed.media.audioIntegrity.sampleCount,240000);
  assert.equal(fixed.media.assemblyIntegrity.sourceSha256,fixed.receipt.mediaSha256);
  assert.equal(await repairLowOutputAudio(fixed.media),null);
  assert.equal(await repairLowOutputAudio(media('1')),null);
  assert.equal(await repairLowOutputAudio(media('1',true)),null);
});

test('local repair persists private source and result once and reuses its receipt',{skip:!process.env.DATABASE_URL,timeout:90000},async()=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),taskId=randomUUID(),token=randomUUID();
  const storage=getObjectStorage(),old={putObject:storage.putObject,readObject:storage.readObject,deleteObject:storage.deleteObject};
  const objects=new Map<string,Buffer>();let puts=0;
  storage.putObject=async input=>{puts++;objects.set(input.objectKey,Buffer.from(input.body));return{bucket:'fixture',objectKey:input.objectKey,byteSize:input.body.length};};
  storage.readObject=async(_bucket,key)=>objects.get(key)!;storage.deleteObject=async(_bucket,key)=>objects.delete(key);
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Audio fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[workspace,org]);
    const policy={maxReviewCalls:1,...captureQualityResilience([{shots:[{index:1}]}],1),outputRecoveryPolicy:captureOutputRecoveryPolicy(1)};
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,input_snapshot) VALUES($1,$2,'product-video','running',$3,$4,$5::jsonb)",[taskId,workspace,randomUUID(),token,JSON.stringify({outputQualityPolicy:policy})]);
    const input={workspaceId:workspace,taskId,variantIndex:1,binding:'a'.repeat(64),media:media(),onProgress:async()=>{}};
    const first=await withGenerationExecution(token,()=>prepareOutputLocalAudio(input));
    const second=await withGenerationExecution(token,()=>prepareOutputLocalAudio(input));
    assert.ok(first.localAudioRepair);assert.deepEqual(first.buffer,second.buffer);assert.equal(puts,2);
    assert.equal((await query("SELECT count(*)::int AS n FROM assets WHERE workspace_id=$1 AND metadata->>'artifactRole'='quarantined'",[workspace]))!.rows[0].n,2);
    assert.equal((await query('SELECT count(*)::int AS n FROM output_local_audio_repairs WHERE task_id=$1',[taskId]))!.rows[0].n,1);
    await assert.rejects(()=>withGenerationExecution(token,()=>prepareOutputLocalAudio({...input,binding:'b'.repeat(64)})),{code:'OUTPUT_AUDIO_REPAIR_BINDING_CHANGED'});
  }finally{Object.assign(storage,old);await dispose();}
});
