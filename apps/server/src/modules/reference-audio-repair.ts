import { createHash } from 'node:crypto';
import {referenceSpeechRequestKey} from '../infrastructure/reference-speech-request-key.js';
import { referenceAnalysisPolicy as policy, type AudioChunkPlan } from '../infrastructure/reference-analysis-policy.js';
import { withReferenceAudio } from '../infrastructure/reference-audio.js';
import { assessAcousticRepair } from '../infrastructure/reference-repair.js';
import { transcribeSpeech, validateTranscript,isSpeechExecutionUnknown, type SpeechConfig, type Transcript } from '../infrastructure/ai-providers/speech.js';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';
import { beginReferenceRun, claimReferenceChunk, finishReferenceChunk, reconcileReferenceChunk } from './reference-analysis-runtime.js';
import type { ProofreadReport } from '../skills/transcript-proofread/index.js';
import { repairReferenceAudioWithSecondary } from './reference-secondary-repair.js';

export async function repairReferenceAudio(input:{taskId:string;workspaceId:string;bytes:Buffer;duration:number;config:SpeechConfig;
  transcript:Transcript;report:ProofreadReport;secondaryAsrVersion?:1}) {
  if(input.secondaryAsrVersion===1)return repairReferenceAudioWithSecondary(input);
  const issues=[...new Set(input.report.issues.filter(issue=>issue.kind==='recognition').map(issue=>issue.index))];
  if(!issues.length)return {transcript:input.transcript,repairs:[],changed:false,budgetExceeded:false,supportedIndices:[] as number[]};
  const existing=(await query<{binding:string}>('SELECT binding FROM reference_analysis_runs WHERE task_id=$1 AND workspace_id=$2',[input.taskId,input.workspaceId]))?.rows[0];
  if(!existing)throw new HttpError(409,'ANALYSIS_RUN_REQUIRED');
  const run=await beginReferenceRun(input.taskId,input.workspaceId,existing.binding,input.duration);
  const segments=input.transcript.segments.map(segment=>({...segment}));
  const repairs:Record<string,unknown>[]=[];
  await withReferenceAudio(input.bytes,input.duration,async slice=>{
    for(const index of issues.slice(0,policy.maxLocalAudioRepairs)) {
      const segment=segments[index];
      if(!segment||segment.end-segment.start>29){repairs.push({index,status:'insufficient',reason:'repair-range-unsupported'});continue;}
      const binding=createHash('sha256').update(JSON.stringify([index,segment,input.config.transcriptionModel,input.config.sourceRevision])).digest('hex');
      const plan:AudioChunkPlan={key:'repair-'+index+'-'+binding,start:segment.start,end:segment.end,
        inputStart:Math.max(0,segment.start-.75),inputEnd:Math.min(input.duration,segment.end+.75)};
      const chunk=await claimReferenceChunk(run,plan,'repair',true);
      const requestKey=referenceSpeechRequestKey({workspaceId:input.workspaceId,runId:run.id,chunkId:chunk.id,kind:'repair',attempts:chunk.attempts});
      let candidate:Transcript;
      if(chunk.reused) {
        candidate=validateTranscript(chunk.result,plan.inputEnd-plan.inputStart);
      } else if(chunk.reconcile) {
        candidate=await reconcileReferenceChunk(run,input.config,requestKey,plan.inputEnd-plan.inputStart);
        await finishReferenceChunk(run,chunk.id,candidate);
      } else {
        let submitted=false;
        try {
          const audio=await slice(plan.inputStart,plan.inputEnd);
          submitted=true;
          candidate=await transcribeSpeech(input.config,audio,plan.inputEnd-plan.inputStart,policy.chunkInferenceTimeoutMs,
            {queueTimeoutMs:policy.chunkQueueTimeoutMs,maxAttempts:1,
              requestKey});
          await finishReferenceChunk(run,chunk.id,candidate);
        }catch(error) {
          const code=error&&typeof error==='object'&&'code'in error?String(error.code):'REFERENCE_REPAIR_FAILED';
          const unknown=submitted&&isSpeechExecutionUnknown(error);
          await finishReferenceChunk(run,chunk.id,null,code,unknown);
          if(!unknown)throw error;
          candidate=await reconcileReferenceChunk(run,input.config,requestKey,plan.inputEnd-plan.inputStart);
          await finishReferenceChunk(run,chunk.id,candidate);
        }
      }
      const selected=candidate.segments.flatMap(part=>{
        const words=part.words?.filter(word=>{const middle=(word.start+word.end)/2+plan.inputStart;return middle>=segment.start&&middle<segment.end;});
        return words?.length?[{...part,words,text:words.map(word=>word.word).join('')}]:[];
      });
      const decision=assessAcousticRepair(segment,selected);
      repairs.push({index,chunkId:chunk.id,original:segment.text,candidate:decision.text,status:decision.eligible?'candidate-supported':'insufficient',...decision});
      if(decision.eligible)segments[index]={...segment,text:decision.text,words:undefined};
    }
  });
  return {transcript:validateTranscript({...input.transcript,segments,text:segments.map(segment=>segment.text).join(' ')},input.duration),repairs,
    changed:segments.some((segment,index)=>segment.text!==input.transcript.segments[index].text),
    budgetExceeded:issues.length>policy.maxLocalAudioRepairs,supportedIndices:[] as number[]};
}
