import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {withTransaction} from '../infrastructure/postgres.js';
import {HttpError} from '../infrastructure/http.js';
import {discoverLocalSecondaryAsr,readTranscriptionResult,transcribeSpeech,validateTranscript,isSpeechExecutionUnknown,type SpeechConfig,type Transcript} from '../infrastructure/ai-providers/speech.js';
import {lockOutputTask} from './output-candidate-repository.js';
import {isFissionSpeechNotDispatched} from './fission-speech-spend-dispatch.js';

type Scope={workspaceId:string;taskId:string;assetId:string;binding:string};
type Selection={model:string;revision:string};
const unknown=()=>new HttpError(409,'NATIVE_SPEECH_EXECUTION_UNKNOWN','原声识别执行结果未知，已保留请求凭据，未重复上传或启动备用识别');
const ownership=(error:unknown)=>error instanceof HttpError&&['GENERATION_EXECUTION_REPLACED','TASK_ENTERPRISE_ACCESS_REVOKED'].includes(error.code);

export async function copyNativeSpeechRecovery(client:PoolClient,workspaceId:string,fromTaskId:string,toTaskId:string){
  await client.query('INSERT INTO native_speech_recovery_runs(workspace_id,task_id,asset_id,binding,secondary_selection,created_at) SELECT workspace_id,$3,asset_id,binding,secondary_selection,created_at FROM native_speech_recovery_runs WHERE workspace_id=$1 AND task_id=$2',[workspaceId,fromTaskId,toTaskId]);
  await client.query("INSERT INTO native_speech_recovery_requests(workspace_id,task_id,asset_id,kind,request_key,source_request_id,model,model_revision,status,transcript,error_code,owner_token,started_at,finished_at) SELECT workspace_id,$3,asset_id,kind,request_key,coalesce(source_request_id,id),model,model_revision,CASE WHEN status='running' THEN 'unknown-execution' ELSE status END,transcript,error_code,owner_token,started_at,finished_at FROM native_speech_recovery_requests WHERE workspace_id=$1 AND task_id=$2",[workspaceId,fromTaskId,toTaskId]);
}

async function lock(client:PoolClient,scope:Scope){
  const token=await lockOutputTask(client,scope.workspaceId,scope.taskId);
  const task=(await client.query('SELECT parameters FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[scope.taskId,scope.workspaceId])).rows[0];
  if(task.parameters?.nativeSpeechRecoveryVersion!==1||task.parameters?.audioMode!=='model-native'||task.parameters?.renderMode!=='ai-original')throw new HttpError(409,'NATIVE_SPEECH_RECOVERY_POLICY_INVALID');
  if(!(await client.query("SELECT 1 FROM assets a WHERE a.id=$1 AND a.workspace_id=$2 AND a.status='ready' AND a.deleted_at IS NULL AND EXISTS(SELECT 1 FROM fission_original_shots s WHERE s.workspace_id=a.workspace_id AND s.task_id=$3 AND s.asset_id=a.id)",[scope.assetId,scope.workspaceId,scope.taskId])).rowCount)throw new HttpError(404,'NATIVE_REVIEW_SHOT_NOT_FOUND');
  return token;
}

/** Original audio and configuration are frozen once, including unavailable backup capability. */
export async function openNativeSpeechRecovery(scope:Scope){
  if(!/^[a-f0-9]{64}$/.test(scope.binding))throw new HttpError(409,'NATIVE_SPEECH_BINDING_INVALID');
  await withTransaction(async client=>{
    await lock(client,scope);
    await client.query('INSERT INTO native_speech_recovery_runs(workspace_id,task_id,asset_id,binding) VALUES($1,$2,$3,$4) ON CONFLICT(task_id,asset_id) DO NOTHING',[scope.workspaceId,scope.taskId,scope.assetId,scope.binding]);
    const row=(await client.query('SELECT binding FROM native_speech_recovery_runs WHERE workspace_id=$1 AND task_id=$2 AND asset_id=$3',[scope.workspaceId,scope.taskId,scope.assetId])).rows[0];
    if(row?.binding!==scope.binding)throw new HttpError(409,'NATIVE_SPEECH_BINDING_CHANGED','音频、脚本或识别配置已变化，未追加请求');
  });
  return {recognize,secondary,assertCurrent:(client:PoolClient)=>lock(client,scope)};

  async function secondary(config:SpeechConfig):Promise<Selection|null>{
    const saved=await withTransaction(async client=>{await lock(client,scope);return (await client.query('SELECT secondary_selection FROM native_speech_recovery_runs WHERE workspace_id=$1 AND task_id=$2 AND asset_id=$3',[scope.workspaceId,scope.taskId,scope.assetId])).rows[0].secondary_selection;});
    if(saved!==null)return saved.selection as Selection|null;
    let selection:Selection|null=null;
    try{selection=await discoverLocalSecondaryAsr(config);}catch(error){if(ownership(error))throw error;}
    return withTransaction(async client=>{
      await lock(client,scope);
      const row=(await client.query("UPDATE native_speech_recovery_runs SET secondary_selection=coalesce(secondary_selection,$4::jsonb) WHERE workspace_id=$1 AND task_id=$2 AND asset_id=$3 RETURNING secondary_selection",[scope.workspaceId,scope.taskId,scope.assetId,JSON.stringify({selection})])).rows[0];
      return row.secondary_selection.selection as Selection|null;
    });
  }

  async function recognize(config:SpeechConfig,audio:Buffer,duration:number,kind:'primary'|'secondary',selection?:Selection):Promise<Transcript|null>{
    const claim=await withTransaction(async client=>{
      const token=await lock(client,scope);
      const row=(await client.query('SELECT * FROM native_speech_recovery_requests WHERE workspace_id=$1 AND task_id=$2 AND asset_id=$3 AND kind=$4 FOR UPDATE',[scope.workspaceId,scope.taskId,scope.assetId,kind])).rows[0];
      if(row){
        if(row.model!==config.transcriptionModel||row.model_revision!==(selection?.revision??null))throw new HttpError(409,'NATIVE_SPEECH_BINDING_CHANGED');
        if(row.status==='succeeded')return {id:String(row.id),key:String(row.request_key),token,reused:true as const,transcript:validateTranscript(row.transcript,duration)??null};
        if(row.status==='failed')return {id:String(row.id),key:String(row.request_key),token,reused:true as const,transcript:null};
        if(row.status==='running'&&row.owner_token===token)return {blocked:true as const};
        await client.query("UPDATE native_speech_recovery_requests SET status='unknown-execution',owner_token=$2,error_code='NATIVE_SPEECH_EXECUTION_UNKNOWN' WHERE id=$1",[row.id,token]);
        return {id:String(row.id),key:String(row.request_key),token,reconcile:true as const};
      }
      if(kind==='secondary'){
        const primary=(await client.query("SELECT status FROM native_speech_recovery_requests WHERE workspace_id=$1 AND task_id=$2 AND asset_id=$3 AND kind='primary'",[scope.workspaceId,scope.taskId,scope.assetId])).rows[0];
        if(primary?.status!=='succeeded')throw unknown();
        const used=(await client.query("SELECT count(*)::int AS n FROM native_speech_recovery_requests WHERE workspace_id=$1 AND task_id=$2 AND kind='secondary'",[scope.workspaceId,scope.taskId])).rows[0].n;
        if(used>=8)return {budget:true as const};
        const pinned=(await client.query('SELECT secondary_selection FROM native_speech_recovery_runs WHERE workspace_id=$1 AND task_id=$2 AND asset_id=$3',[scope.workspaceId,scope.taskId,scope.assetId])).rows[0]?.secondary_selection?.selection;
        if(!selection||pinned?.model!==selection.model||pinned?.revision!==selection.revision||config.transcriptionModel!==selection.model)throw new HttpError(409,'NATIVE_SPEECH_SECONDARY_CHANGED');
      }
      const key=createHash('sha256').update(scope.workspaceId+':'+scope.taskId+':'+scope.assetId+':'+scope.binding+':'+kind).digest('hex');
      const inserted=(await client.query("INSERT INTO native_speech_recovery_requests(workspace_id,task_id,asset_id,kind,request_key,model,model_revision,status,owner_token) VALUES($1,$2,$3,$4,$5,$6,$7,'running',$8) RETURNING id",[scope.workspaceId,scope.taskId,scope.assetId,kind,key,config.transcriptionModel,selection?.revision??null,token])).rows[0];
      return {id:String(inserted.id),key,token,reconcile:false as const};
    });
    if('blocked'in claim)throw unknown();
    if('budget'in claim)return null;
    if(claim.reused===true)return claim.transcript;
    if(claim.reconcile){
      let found:Awaited<ReturnType<typeof readTranscriptionResult>>;
      try{found=await readTranscriptionResult(config,claim.key,duration,{workspaceId:scope.workspaceId,taskId:scope.taskId});}catch(error){if(ownership(error))throw error;throw unknown();}
      if(found.status==='running'||found.status==='unavailable')throw unknown();
      const transcript=found.status==='succeeded'?found.transcript:null;
      await finish(transcript?'succeeded':'failed',transcript,transcript?undefined:'NATIVE_SPEECH_UPSTREAM_FAILED');return transcript;
    }
    let submitted=false;
    try{
      const result=await transcribeSpeech(config,audio,duration,60_000,{queueTimeoutMs:120_000,maxAttempts:1,requestKey:claim.key,onSlotAcquired:async()=>{
        await withTransaction(async client=>{await lock(client,scope);});
        if(selection){const current=await discoverLocalSecondaryAsr({...config,transcriptionModel:await primaryModel()});if(current?.model!==selection.model||current.revision!==selection.revision)throw new HttpError(409,'NATIVE_SPEECH_SECONDARY_CHANGED');}
      },beforeSubmit:async()=>{await withTransaction(async client=>{await lock(client,scope);});submitted=true;}});
      await finish('succeeded',result);return result;
    }catch(error){
      if(ownership(error))throw error;
      const code=error&&typeof error==='object'&&'code'in error?String(error.code):'NATIVE_SPEECH_FAILED';
      const uncertain=submitted&&!isFissionSpeechNotDispatched(error)&&(isSpeechExecutionUnknown(error)||code==='SPEECH_API_UNAVAILABLE'||!/^(SPEECH_|NATIVE_SPEECH_SECONDARY_CHANGED)/.test(code));
      await finish(uncertain?'unknown-execution':'failed',null,code);
      if(uncertain)throw unknown();return null;
    }

    async function primaryModel(){return withTransaction(async client=>{await lock(client,scope);return String((await client.query("SELECT model FROM native_speech_recovery_requests WHERE workspace_id=$1 AND task_id=$2 AND asset_id=$3 AND kind='primary'",[scope.workspaceId,scope.taskId,scope.assetId])).rows[0].model);});}
    async function finish(status:string,transcript:Transcript|null,errorCode?:string){
      await withTransaction(async client=>{
        const token=await lock(client,scope);
        if(token!==claim.token)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
        const saved=await client.query("UPDATE native_speech_recovery_requests SET status=$4,transcript=$5::jsonb,error_code=$6,finished_at=now() WHERE id=$1 AND workspace_id=$2 AND owner_token=$3 AND status IN ('running','unknown-execution') RETURNING id",[claim.id,scope.workspaceId,token,status,JSON.stringify(transcript),errorCode??null]);
        if(!saved.rowCount)throw new HttpError(409,'GENERATION_EXECUTION_REPLACED');
      });
    }
  }
}
