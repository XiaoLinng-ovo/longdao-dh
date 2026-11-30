import {createHash} from 'node:crypto';
import {HttpError} from './http.js';

export type ReferenceSpeechKind='audio'|'repair'|'boundary'|'primary-repair'|'secondary-repair'|'ocr';
/** Preserve the existing upstream keys, including pre-quota OCR recovery keys. */
export function referenceSpeechRequestKey(input:{workspaceId:string;runId:string;chunkId:string;kind:ReferenceSpeechKind;attempts:number}):string {
  let suffix:string;
  if(input.kind==='audio'||input.kind==='repair'){
    if(!Number.isSafeInteger(input.attempts)||input.attempts<1)throw new HttpError(409,'SPEECH_REQUEST_PROOF_INVALID');
    suffix=String(input.attempts);
  }else if(input.kind==='boundary')suffix='boundary-v1';
  else if(input.kind==='primary-repair'||input.kind==='secondary-repair')suffix='repair-v2';
  else if(input.kind==='ocr')suffix='subtitle-ocr-v1';
  else throw new HttpError(409,'SPEECH_REQUEST_PROOF_INVALID');
  return createHash('sha256').update([input.workspaceId,input.runId,input.chunkId,suffix].join(':')).digest('hex');
}
