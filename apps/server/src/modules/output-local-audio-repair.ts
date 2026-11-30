import { createHash,randomUUID } from 'node:crypto';
import { query,withTransaction } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { withMediaTaskProgress } from '../infrastructure/media-task-progress.js';
import { repairLowOutputAudio } from '../infrastructure/output-audio-repair.js';
import type { OriginalRendered } from '../infrastructure/original-renderer.js';
import { lockOutputTask } from './output-candidate-repository.js';
import { validateOutputRecoveryPolicy } from '../infrastructure/output-recovery-policy.js';

/** Before any review, preserve both media identities; a retry reuses the local receipt, not old review verdicts. */
export async function prepareOutputLocalAudio(input:{workspaceId:string;taskId:string;variantIndex:number;binding:string;media:OriginalRendered;onProgress:()=>Promise<void>}):Promise<OriginalRendered>{
  const sourceSha256=createHash('sha256').update(input.media.buffer).digest('hex');
  const row=await withTransaction(async c=>{
    const token=await lockOutputTask(c,input.workspaceId,input.taskId);
    const task=(await c.query('SELECT input_snapshot FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[input.taskId,input.workspaceId])).rows[0];
    if(validateOutputRecoveryPolicy(task.input_snapshot?.outputQualityPolicy??{})?.maxLocalAudioRepairs!==1)throw new HttpError(409,'OUTPUT_AUDIO_REPAIR_NOT_AUTHORIZED');
    const old=(await c.query('SELECT * FROM output_local_audio_repairs WHERE workspace_id=$1 AND task_id=$2 AND variant_index=$3 FOR UPDATE',[input.workspaceId,input.taskId,input.variantIndex])).rows[0];
    if(old){
      if(old.binding!==input.binding||old.source_sha256!==sourceSha256)throw new HttpError(409,'OUTPUT_AUDIO_REPAIR_BINDING_CHANGED');
      if(old.status==='running'){
        if(old.owner_token===token)throw new HttpError(409,'OUTPUT_AUDIO_REPAIR_RUNNING');
        await c.query("UPDATE output_local_audio_repairs SET status='failed',error_code='OUTPUT_AUDIO_REPAIR_INTERRUPTED',updated_at=now() WHERE id=$1",[old.id]);
        return {...old,status:'failed'};
      }
      return old;
    }
    return (await c.query("INSERT INTO output_local_audio_repairs(workspace_id,task_id,variant_index,binding,source_sha256,owner_token,deadline_at,status) SELECT $1,$2,$3,$4,$5,$6,LEAST(now()+interval '30 minutes',COALESCE(started_at+(timeout_seconds*interval '1 second'),now()+interval '30 minutes')),'running' FROM generation_tasks WHERE id=$2 RETURNING *",[input.workspaceId,input.taskId,input.variantIndex,input.binding,sourceSha256,token])).rows[0];
  });
  const storage=getObjectStorage();
  if(row.status==='succeeded'&&row.repaired_asset_id){
    const asset=(await query("SELECT bucket,object_key,metadata FROM assets WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL",[row.repaired_asset_id,input.workspaceId]))?.rows[0];
    if(!asset)throw new HttpError(409,'OUTPUT_AUDIO_REPAIR_UNAVAILABLE');
    const buffer=await storage.readObject(asset.bucket,asset.object_key,300*1024*1024);
    if(createHash('sha256').update(buffer).digest('hex')!==row.receipt?.mediaSha256)throw new HttpError(409,'OUTPUT_AUDIO_REPAIR_HASH_CHANGED');
    return {...input.media,buffer,byteSize:buffer.length,assemblyIntegrity:{...input.media.assemblyIntegrity,sourceSha256:row.receipt.mediaSha256},audioIntegrity:row.receipt.audioIntegrity,localAudioRepair:row.receipt};
  }
  if(row.status!=='running')return input.media;
  let repaired:Awaited<ReturnType<typeof repairLowOutputAudio>>;
  try{
    if(Date.parse(row.deadline_at)<=Date.now())throw new HttpError(409,'OUTPUT_AUDIO_REPAIR_DEADLINE_EXCEEDED');
    repaired=await withMediaTaskProgress(input.onProgress,async signal=>{
      const remaining=Date.parse(row.deadline_at)-Date.now();
      const deadlineSignal=AbortSignal.timeout(Math.max(1,remaining));
      return repairLowOutputAudio(input.media,signal?AbortSignal.any([signal,deadlineSignal]):deadlineSignal);
    });
  }catch(error){
    await withTransaction(async c=>{
      const token=await lockOutputTask(c,input.workspaceId,input.taskId);
      await c.query("UPDATE output_local_audio_repairs SET status='failed',error_code=$3,updated_at=now() WHERE id=$1 AND owner_token=$2 AND status='running'",[row.id,token,error instanceof HttpError?error.code:'OUTPUT_AUDIO_REPAIR_FAILED']);
    });
    return input.media;
  }
  const uploaded:{id:string;key:string;bucket:string;bytes:Buffer;role:string}[]=[];
  try{
    if(repaired)for(const [role,bytes]of [['source',input.media.buffer],['repaired',repaired.media.buffer]] as const){
      const id=randomUUID(),key=input.workspaceId+'/output-audio-repairs/'+row.id+'/'+role+'.mp4';
      const object=await storage.putObject({objectKey:key,body:bytes,mimeType:'video/mp4'});
      if(!object||object.byteSize!==bytes.length)throw new Error('Repair object incomplete');
      uploaded.push({id,key,bucket:object.bucket,bytes,role});
    }
    await withTransaction(async c=>{
      const token=await lockOutputTask(c,input.workspaceId,input.taskId);
      const owned=await c.query("SELECT 1 FROM output_local_audio_repairs WHERE id=$1 AND owner_token=$2 AND status='running' AND deadline_at>now() FOR UPDATE",[row.id,token]);
      if(!owned.rowCount)throw new HttpError(409,'OUTPUT_AUDIO_REPAIR_OWNER_CHANGED');
      for(const asset of uploaded)await c.query("INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,$3,$4,$5,'video','video/mp4',$6,'ready',$7::jsonb)",[asset.id,input.workspaceId,storage.storageProvider,asset.bucket,asset.key,asset.bytes.length,JSON.stringify({kind:'generation-output-candidate',artifactRole:'quarantined',generationTaskId:input.taskId,repairRole:asset.role,sourceSha256:createHash('sha256').update(asset.bytes).digest('hex')})]);
      await c.query("UPDATE output_local_audio_repairs SET status='succeeded',source_asset_id=$2,repaired_asset_id=$3,receipt=$4::jsonb,updated_at=now() WHERE id=$1",[row.id,uploaded.find(a=>a.role==='source')?.id??null,uploaded.find(a=>a.role==='repaired')?.id??null,JSON.stringify(repaired?.receipt??null)]);
    });
  }catch(error){
    // A lost COMMIT acknowledgement is resolved from durable asset references before cleanup.
    for(const asset of uploaded){
      const referenced=(await query('SELECT 1 FROM assets WHERE id=$1 AND workspace_id=$2',[asset.id,input.workspaceId]))?.rowCount;
      if(!referenced)await storage.deleteObject(asset.bucket,asset.key).catch(()=>undefined);
    }
    throw error;
  }
  return repaired?.media??input.media;
}
