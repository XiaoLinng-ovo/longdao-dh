import {query} from '../infrastructure/postgres.js';
import {OriginalSpeechError} from '../infrastructure/original-speech-errors.js';
import {getObjectStorage} from '../infrastructure/storage.js';
import {synthesizeSpeech,type SpeechConfig} from '../infrastructure/ai-providers/speech.js';
import {cachedOriginalSpeech,inspectOriginalSpeech,originalSpeechFingerprint,speechSha256,validateSpeechBytes,type OriginalSpeechStore,type PreparedOriginalSpeech} from '../infrastructure/original-speech.js';
import {withMediaTaskProgress} from '../infrastructure/media-task-progress.js';
import {isFissionSpeechNotDispatched} from './fission-speech-spend-dispatch.js';

type CacheRow={id:string;status:string;checksum:string|null;byteSize:string;durationSeconds:number|null;metadata:Record<string,unknown>};
export async function originalSpeechCache(input:{workspaceId:string;taskId:string;cacheTaskId?:string;config:SpeechConfig;language:string;onProgress:()=>Promise<void>}) {
  const owner=input.cacheTaskId??input.taskId;
  const owned=(await query('SELECT id FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[owner,input.workspaceId]))?.rows[0];
  if(!owned)throw new Error('配音缓存任务不属于当前工作区');
  const storage=getObjectStorage();
  const storeFor=(text:string,seconds:number):OriginalSpeechStore=>{
    const fingerprint=originalSpeechFingerprint(input.config,text,input.language,seconds);
    const key=input.workspaceId+'/original-speech/'+owner+'/'+fingerprint+'.wav';
    const find=async()=> (await query<CacheRow>(
      'SELECT id,status,checksum,byte_size AS "byteSize",duration_seconds AS "durationSeconds",metadata FROM assets WHERE workspace_id=$1 AND storage_provider=$2 AND bucket=$3 AND object_key=$4 AND deleted_at IS NULL',
      [input.workspaceId,storage.storageProvider,storage.defaultBucket,key]))?.rows[0];
    return {
      claim:async()=>{
        await input.onProgress();
        const prior=(await query<{storage_provider:string;bucket:string;deleted_at:unknown}>(
          'SELECT storage_provider,bucket,deleted_at FROM assets WHERE workspace_id=$1 AND object_key=$2',
          [input.workspaceId,key]))?.rows??[];
        if(prior.some(row=>row.storage_provider!==storage.storageProvider||row.bucket!==storage.defaultBucket||row.deleted_at))throw cacheInvalid();
        const created=await query('INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) '+
          "VALUES($1,$2,$3,$4,'audio','audio/wav',0,'pending',$5::jsonb) ON CONFLICT(workspace_id,storage_object_id) WHERE deleted_at IS NULL DO NOTHING RETURNING id",
          [input.workspaceId,storage.storageProvider,storage.defaultBucket,key,JSON.stringify({kind:'ai-original-speech',generationTaskId:owner,fingerprint,version:1,speechDispatchTaskId:input.taskId,language:input.language,targetSeconds:seconds})]);
        if(created?.rowCount)return 'claimed';
        const reclaimed=await query("UPDATE assets SET metadata=(metadata-'speechNotDispatched')||jsonb_build_object('speechDispatchTaskId',$5::text),updated_at=now() WHERE workspace_id=$1 AND storage_provider=$2 AND bucket=$3 AND object_key=$4 AND status='pending' AND deleted_at IS NULL AND metadata->>'fingerprint'=$6 AND metadata->>'speechNotDispatched'='true' RETURNING id",
          [input.workspaceId,storage.storageProvider,storage.defaultBucket,key,input.taskId,fingerprint]);
        if(reclaimed?.rowCount)return 'claimed';
        return (await find())?.status==='ready'?'ready':'uncertain';
      },
      read:async()=>{
        await input.onProgress();
        const row=await find();
        if(!row||row.status!=='ready'||row.metadata.fingerprint!==fingerprint||!row.checksum||!row.durationSeconds||Number(row.byteSize)>16*1024*1024)throw cacheInvalid();
        const bytes=await storage.readObject(storage.defaultBucket,key,16*1024*1024);
        validateSpeechBytes(bytes);
        if(bytes.length!==Number(row.byteSize)||speechSha256(bytes)!==row.checksum)throw cacheInvalid();
        const durationSeconds=await inspectOriginalSpeech(bytes,input.onProgress);
        if(Math.abs(durationSeconds-Number(row.durationSeconds))>0.002)throw cacheInvalid();
        return {bytes,durationSeconds};
      },
      save:async(speech:PreparedOriginalSpeech)=>{
        await storage.putObject({objectKey:key,body:speech.bytes,mimeType:'audio/wav'});
        const check=await storage.readObject(storage.defaultBucket,key,16*1024*1024);
        if(speechSha256(check)!==speechSha256(speech.bytes))throw cacheInvalid();
        const updated=await query("UPDATE assets SET status='ready',byte_size=$5,checksum=$6,duration_seconds=$7,updated_at=now() "+
          "WHERE workspace_id=$1 AND storage_provider=$2 AND bucket=$3 AND object_key=$4 AND status='pending' AND deleted_at IS NULL RETURNING id",
          [input.workspaceId,storage.storageProvider,storage.defaultBucket,key,speech.bytes.length,speechSha256(speech.bytes),speech.durationSeconds]);
        if(!updated?.rowCount)throw cacheInvalid();
      },
    };
  };
  return {
    prepare:(text:string,seconds:number)=>cachedOriginalSpeech({store:storeFor(text,seconds),
      synthesize:async()=>{
        const fingerprint=originalSpeechFingerprint(input.config,text,input.language,seconds);
        try{return await withMediaTaskProgress(input.onProgress,signal=>synthesizeSpeech(input.config,text,signal,{requestKey:fingerprint}));}
        catch(error){
          if(isFissionSpeechNotDispatched(error))await query("UPDATE assets SET metadata=metadata||'{\"speechNotDispatched\":true}'::jsonb WHERE workspace_id=$1 AND status='pending' AND deleted_at IS NULL AND metadata->>'kind'='ai-original-speech' AND metadata->>'fingerprint'=$2 AND metadata->>'generationTaskId'=$3 AND metadata->>'speechDispatchTaskId'=$4",[input.workspaceId,fingerprint,owner,input.taskId]);
          throw error;
        }
      },
      inspect:bytes=>inspectOriginalSpeech(bytes,input.onProgress)}),
    read:(text:string,seconds:number)=>storeFor(text,seconds).read(),
  };
}
function cacheInvalid(){return new OriginalSpeechError('ORIGINAL_SPEECH_CACHE_INVALID','已付费配音缓存缺失、损坏或依赖不匹配，已停止自动合成；请联系管理员核对');}
