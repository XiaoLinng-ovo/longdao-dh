import {referenceSpeechRequestKey} from '../infrastructure/reference-speech-request-key.js';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { referenceAnalysisPolicy as policy,type AudioChunkPlan } from '../infrastructure/reference-analysis-policy.js';
import { withReferenceAudio } from '../infrastructure/reference-audio.js';
import { assessAcousticRepair } from '../infrastructure/reference-repair.js';
import { boundaryInputFingerprint } from '../infrastructure/reference-boundary-recovery.js';
import { transcriptBinding } from '../infrastructure/transcript-checkpoint.js';
import { discoverLocalSecondaryAsr,transcribeSpeech,validateTranscript,isSpeechExecutionUnknown,type Transcript,type SpeechConfig } from '../infrastructure/ai-providers/speech.js';
import { beginReferenceRun,claimReferenceChunk,finishReferenceChunk,reconcileReferenceChunk,assertReferenceRun } from './reference-analysis-runtime.js';
import type { ProofreadReport } from '../skills/transcript-proofread/index.js';

type Input={taskId:string;workspaceId:string;bytes:Buffer;duration:number;config:SpeechConfig;transcript:Transcript;report:ProofreadReport};
type Run=Awaited<ReturnType<typeof beginReferenceRun>>;
const ownership=(error:unknown)=>error instanceof HttpError&&['ANALYSIS_LEASE_LOST','GENERATION_EXECUTION_REPLACED','TASK_ENTERPRISE_ACCESS_REVOKED'].includes(error.code);
async function secondaryConfig(run:Run,input:Input){
  const binding=transcriptBinding(input.bytes,'','',input.duration,input.config);
  let saved=(await query<{value:unknown}>('SELECT secondary_asr AS value FROM reference_analysis_runs WHERE id=$1 AND workspace_id=$2',[run.id,run.workspaceId]))!.rows[0].value;
  if(!saved||typeof saved!=='object'||!('version'in saved)||saved.version!==1||!('binding'in saved)||saved.binding!==binding)throw new HttpError(409,'ANALYSIS_BINDING_CHANGED');
  if(!('selection'in saved)){
    let selection:Awaited<ReturnType<typeof discoverLocalSecondaryAsr>>=null;
    try{selection=await discoverLocalSecondaryAsr(input.config);}catch(error){if(ownership(error))throw error;}
    await assertReferenceRun(run);
    const result=await query("UPDATE reference_analysis_runs r SET secondary_asr=CASE WHEN secondary_asr ? 'selection' THEN secondary_asr ELSE secondary_asr || jsonb_build_object('selection',$4::jsonb) END FROM generation_tasks t WHERE r.id=$1 AND r.workspace_id=$2 AND r.owner_token=$3 AND t.id=r.task_id AND t.workspace_id=r.workspace_id AND t.execution_token=$3 AND t.status='running' AND r.deadline_at>now() AND r.lease_until>now() RETURNING r.secondary_asr AS value",[run.id,run.workspaceId,run.token,JSON.stringify(selection)]);
    if(!result?.rowCount)throw new HttpError(409,'ANALYSIS_LEASE_LOST');saved=result.rows[0].value;
  }
  if(!saved||typeof saved!=='object'||!('version'in saved)||saved.version!==1||!('binding'in saved)||saved.binding!==binding||!('selection'in saved))throw new HttpError(409,'ANALYSIS_BINDING_CHANGED');
  const selection=saved.selection;
  if(selection===null)return null;
  if(!selection||typeof selection!=='object'||!('model'in selection)||typeof selection.model!=='string'||!['faster-whisper-small','faster-whisper-large-v3-turbo'].includes(selection.model)||selection.model===input.config.transcriptionModel||!('revision'in selection)||typeof selection.revision!=='string'||!/^[a-f0-9]{64}$/.test(selection.revision))throw new HttpError(409,'ANALYSIS_CHECKPOINT_INVALID');
  return {config:{...input.config,transcriptionModel:selection.model},revision:selection.revision};
}

async function recognize(run:Run,plan:AudioChunkPlan,kind:'primary-repair'|'secondary-repair',config:SpeechConfig,slice:(start:number,end:number)=>Promise<Buffer>,verify?:()=>Promise<void>){
  const chunk=await claimReferenceChunk(run,plan,kind,true,true);
  if('failed'in chunk)return null;
  if(chunk.reused)return validateTranscript(chunk.result,plan.inputEnd-plan.inputStart);
  const key=referenceSpeechRequestKey({workspaceId:run.workspaceId,runId:run.id,chunkId:chunk.id,kind,attempts:chunk.attempts});
  if(chunk.reconcile){
    try{const result=await reconcileReferenceChunk(run,config,key,plan.inputEnd-plan.inputStart);await finishReferenceChunk(run,chunk.id,result);return result;}
    catch(error){if(error instanceof HttpError&&error.code==='ANALYSIS_UPSTREAM_FINISHED_FAILED'){await finishReferenceChunk(run,chunk.id,null,error.code);return null;}throw error;}
  }
  let submitted=false;
  try{
    await verify?.();
    const audio=await slice(plan.inputStart,plan.inputEnd);submitted=true;
    const result=await transcribeSpeech(config,audio,plan.inputEnd-plan.inputStart,policy.chunkInferenceTimeoutMs,{queueTimeoutMs:policy.chunkQueueTimeoutMs,maxAttempts:1,requestKey:key,onSlotAcquired:()=>assertReferenceRun(run)});
    await finishReferenceChunk(run,chunk.id,result);return result;
  }catch(error){
    if(ownership(error))throw error;
    const code=error&&typeof error==='object'&&'code'in error?String(error.code):'REFERENCE_REPAIR_FAILED';
    const unknown=submitted&&isSpeechExecutionUnknown(error);
    await finishReferenceChunk(run,chunk.id,null,code,unknown);
    if(unknown)throw new HttpError(409,'ANALYSIS_EXECUTION_UNKNOWN','局部识别执行结果未知，未启动备用或重复提交');
    return null;
  }
}

export async function repairReferenceAudioWithSecondary(input:Input){
  const issues=[...new Set(input.report.issues.filter(issue=>issue.kind==='recognition').map(issue=>issue.index))];
  if(!issues.length)return {transcript:input.transcript,repairs:[] as Record<string,unknown>[],changed:false,budgetExceeded:false,supportedIndices:[] as number[]};
  const existing=(await query<{binding:string}>('SELECT binding FROM reference_analysis_runs WHERE task_id=$1 AND workspace_id=$2',[input.taskId,input.workspaceId]))?.rows[0];
  if(!existing)throw new HttpError(409,'ANALYSIS_RUN_REQUIRED');
  const run=await beginReferenceRun(input.taskId,input.workspaceId,existing.binding,input.duration),segments=input.transcript.segments.map(segment=>({...segment})),repairs:Record<string,unknown>[]=[];
  const configBinding=transcriptBinding(input.bytes,'','',input.duration,input.config);
  await assertReferenceRun(run);
  const pinned=(await query<{value:unknown}>("UPDATE reference_analysis_runs r SET secondary_asr=coalesce(secondary_asr,$4::jsonb) FROM generation_tasks t WHERE r.id=$1 AND r.workspace_id=$2 AND r.owner_token=$3 AND t.id=r.task_id AND t.workspace_id=r.workspace_id AND t.execution_token=$3 AND t.status='running' AND r.deadline_at>now() AND r.lease_until>now() RETURNING r.secondary_asr AS value",[run.id,run.workspaceId,run.token,JSON.stringify({version:1,binding:configBinding})]))?.rows[0]?.value;
  if(!pinned)throw new HttpError(409,'ANALYSIS_LEASE_LOST');
  if(typeof pinned!=='object'||!('version'in pinned)||pinned.version!==1||!('binding'in pinned)||pinned.binding!==configBinding)throw new HttpError(409,'ANALYSIS_BINDING_CHANGED');
  let selected:Awaited<ReturnType<typeof secondaryConfig>>|undefined,budgetExceeded=false;
  await withReferenceAudio(input.bytes,input.duration,async slice=>{
    for(const index of issues.slice(0,policy.maxLocalAudioRepairs)){
      const original=segments[index];if(!original||original.end-original.start>29){repairs.push({index,status:'insufficient',reason:'repair-range-unsupported'});continue;}
      const plan:AudioChunkPlan={key:'semantic-v2-'+index,start:original.start,end:original.end,inputStart:Math.max(0,original.start-.75),inputEnd:Math.min(input.duration,original.end+.75)};
      const fingerprint=boundaryInputFingerprint(plan,{segments:[original],text:original.text});plan.key+='-'+fingerprint+'-'+configBinding;
      const assess=(candidate:Transcript|null)=>assessAcousticRepair(original,candidate?.segments.flatMap(segment=>{
        const words=segment.words?.filter(word=>{const middle=(word.start+word.end)/2+plan.inputStart;return middle>=original.start&&middle<original.end;});
        return words?.length?[{...segment,words,text:words.map(word=>word.word).join('')}]:[];
      })??[]);
      try{
        let candidate=await recognize(run,plan,'primary-repair',input.config,slice),decision=assess(candidate),engine='primary';
        if(!decision.eligible){
          selected??=await secondaryConfig(run,input);
          if(selected){
            const pinned=selected;
            candidate=await recognize(run,{...plan,key:plan.key+'-'+pinned.config.transcriptionModel+'-'+pinned.revision},'secondary-repair',pinned.config,slice,async()=>{
              const current=await discoverLocalSecondaryAsr(input.config);
              if(current?.model!==pinned.config.transcriptionModel||current.revision!==pinned.revision)throw new HttpError(409,'REFERENCE_SECONDARY_ASR_CHANGED','备用识别能力已变化，未提交旧配置请求');
            });decision=assess(candidate);engine='secondary';
          }
        }
        repairs.push({index,original:original.text,candidate:decision.text,status:decision.eligible?'candidate-supported':'insufficient',engine,...decision});
        if(decision.eligible)segments[index]={...original,text:decision.text,words:undefined};
      }catch(error){if(error instanceof HttpError&&error.code==='ANALYSIS_REPAIR_BUDGET_EXCEEDED'){budgetExceeded=true;break;}throw error;}
    }
  });
  return {transcript:validateTranscript({...input.transcript,segments,text:segments.map(s=>s.text).join(' ')},input.duration),repairs,
    changed:segments.some((segment,index)=>segment.text!==input.transcript.segments[index].text),budgetExceeded:budgetExceeded||issues.length>policy.maxLocalAudioRepairs,
    supportedIndices:repairs.filter(repair=>repair.status==='candidate-supported').map(repair=>Number(repair.index))};
}
