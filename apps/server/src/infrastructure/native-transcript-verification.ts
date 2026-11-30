import {createHash} from 'node:crypto';
import {query,withTransaction} from './postgres.js';
import {assertCurrentTaskAccess} from './task-access-context.js';
import {transcribeSpeech,validateTranscript,type SpeechConfig,type Transcript} from './ai-providers/speech.js';
import {HttpError} from './http.js';

import {NATIVE_TRANSCRIPT_POLICY,assertNativeRecognitionQuality,assertNativeTranscript} from './original-execution.js';
import {OriginalNativeMediaError} from './original-native-media.js';
import {openNativeSpeechRecovery} from '../modules/native-speech-recovery.js';
import {assessAcousticRepair} from './reference-repair.js';

export type VerifiedNativeTranscript = Transcript & {humanReview?:{id:string;reviewedBy:string;createdAt:string;receiptKey:string}};

/** Receipts are scoped to exact audio, saved script, decoder configuration and validation policy. */
export async function verifyNativeSpeech(config:SpeechConfig,audio:Buffer,duration:number,context:{workspaceId:string;assetId:string;expected:string;taskId?:string;recoveryVersion?:number}):Promise<VerifiedNativeTranscript> {
  if(context.recoveryVersion!==undefined&&(context.recoveryVersion!==1||!context.taskId))throw new HttpError(409,'NATIVE_SPEECH_RECOVERY_POLICY_INVALID');
  const key=createHash('sha256').update(audio).update(JSON.stringify({duration,expected:context.expected,
    configId:config.configId,sourceRevision:config.sourceRevision,bindingUpdatedAt:config.bindingUpdatedAt,model:config.transcriptionModel,baseUrl:config.baseUrl,credential:config.apiKey,
    policy:NATIVE_TRANSCRIPT_POLICY,decoder:'blind-beam8-word-evidence-v1',language:'zh',format:'wav',...(context.recoveryVersion===1?{recoveryVersion:1}:{})})).digest('hex');
  await assertCurrentTaskAccess();
  const recovery=context.recoveryVersion===1?await openNativeSpeechRecovery({workspaceId:context.workspaceId,taskId:context.taskId!,assetId:context.assetId,binding:key}):undefined;
  const row=(await query("SELECT metadata FROM assets WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL",[context.assetId,context.workspaceId]))?.rows[0];
  if(!row)throw new HttpError(404,'NATIVE_REVIEW_SHOT_NOT_FOUND');
  const receipt=row.metadata?.nativeTranscriptReceipt;
  if(receipt?.key===key) {
    let cached:Transcript|undefined;
    try{cached=validateTranscript(receipt.transcript,duration);}catch{/* Invalid cache is never a validation bypass. */}
    if(cached) {
      const review=(await query('SELECT id,reviewed_by,created_at FROM native_speech_reviews WHERE workspace_id=$1 AND asset_id=$2 AND receipt_key=$3 AND revoked_at IS NULL',[context.workspaceId,context.assetId,key]))?.rows[0];
      return {...cached,...(review?{humanReview:{id:review.id,reviewedBy:review.reviewed_by,createdAt:new Date(review.created_at).toISOString(),receiptKey:key}}:{})} as VerifiedNativeTranscript;
    }
  }
  let transcript=recovery?await recovery.recognize(config,audio,duration,'primary'):await transcribeSpeech(config,audio,duration,60_000);
  if(!transcript)throw new HttpError(409,'NATIVE_SPEECH_RECOVERY_FAILED','原声识别未成功，未重复提交或重新生成视频');
  let recoveryEvidence:Record<string,unknown>|undefined;
  if(recovery){
    let needsRecovery=false;
    try{assertNativeRecognitionQuality(transcript);assertNativeTranscript(context.expected,transcript.text);}catch(error){if(!(error instanceof OriginalNativeMediaError))throw error;needsRecovery=true;}
    if(needsRecovery){
      const selection=await recovery.secondary(config);
      const candidate=selection?await recovery.recognize({...config,transcriptionModel:selection.model},audio,duration,'secondary',selection):null;
      const decision=assessAcousticRepair({start:0,end:duration,text:transcript.text},candidate?.segments??[]);
      let accepted=!!candidate&&decision.eligible;
      if(candidate&&accepted){try{assertNativeRecognitionQuality(candidate);assertNativeTranscript(context.expected,candidate.text);}catch(error){if(!(error instanceof OriginalNativeMediaError))throw error;accepted=false;}}
      recoveryEvidence={version:1,engine:selection?.model??null,accepted,reason:decision.reason,primary:transcript};
      if(candidate&&accepted)transcript=candidate;
    }
  }
  let verdict='passed';
  try{assertNativeRecognitionQuality(transcript);assertNativeTranscript(context.expected,transcript.text);}
  catch(error){if(!(error instanceof OriginalNativeMediaError))throw error;verdict=error.code;}
  await assertCurrentTaskAccess();
  await withTransaction(async client=>{
    if(recovery)await recovery.assertCurrent(client);
    await client.query(
      "UPDATE assets SET metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('nativeTranscriptReceipt',$3::jsonb) WHERE id=$1 AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL",
      [context.assetId,context.workspaceId,JSON.stringify({key,policy:NATIVE_TRANSCRIPT_POLICY,expectedText:context.expected,verdict,transcript,...(recoveryEvidence?{recovery:recoveryEvidence}:{}),checkedAt:new Date().toISOString()})]);
    // A fresh recognition supersedes all prior approvals, even if an old key returns later.
    await client.query('UPDATE native_speech_reviews SET revoked_at=now() WHERE workspace_id=$1 AND asset_id=$2 AND revoked_at IS NULL',[context.workspaceId,context.assetId]);
  });
  return transcript;
}
