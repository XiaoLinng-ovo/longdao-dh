import {query} from './postgres.js';
import {HttpError} from './http.js';
import {generationExecutionToken} from './generation-execution.js';
import {referenceSpeechRequestKey,type ReferenceSpeechKind} from './reference-speech-request-key.js';

export type SpeechResultScope={workspaceId:string;taskId:string};
const denied=()=>new HttpError(403,'SPEECH_RESULT_SCOPE_FORBIDDEN','缺少当前企业及任务的原请求凭据，未读取共享语音服务结果');

export async function assertSpeechResultScope(configWorkspaceId:string|undefined,operation:'asr'|'ocr',requestKey:string,scope?:SpeechResultScope):Promise<string>{
  const workspaceId=scope?.workspaceId??configWorkspaceId;
  if(!workspaceId||configWorkspaceId&&configWorkspaceId!==workspaceId)throw denied();
  if(!scope){
    const owned=await query("SELECT 1 FROM enterprise_speech_jobs WHERE workspace_id=$1 AND operation=$2 AND request_key=$3 AND status<>'queued' LIMIT 1",[workspaceId,operation,requestKey]);
    if(!owned?.rowCount)throw denied();
    return workspaceId;
  }
  const token=generationExecutionToken();
  if(!token)throw denied();
  const task=await query("SELECT 1 FROM generation_tasks WHERE workspace_id=$1 AND id=$2 AND status='running' AND execution_token=$3",[workspaceId,scope.taskId,token]);
  if(!task?.rowCount)throw denied();
  if(operation==='asr'){
    const native=await query('SELECT 1 FROM native_speech_recovery_requests WHERE workspace_id=$1 AND task_id=$2 AND request_key=$3 AND owner_token=$4 LIMIT 1',[workspaceId,scope.taskId,requestKey,token]);
    if(native?.rowCount)return workspaceId;
  }
  const chunks=await query<{runId:string;id:string;kind:ReferenceSpeechKind;attempts:number}>(`SELECT r.id AS "runId",c.id,c.kind,c.attempts
    FROM reference_analysis_runs r JOIN reference_analysis_chunks c ON c.run_id=r.id AND c.workspace_id=r.workspace_id
    WHERE r.workspace_id=$1 AND r.task_id=$2 AND r.deadline_at>now() AND r.lease_until>now()
      AND r.owner_token=$4 AND c.attempts>0 AND c.status<>'pending'
      AND (($3='ocr' AND c.kind='ocr') OR ($3='asr' AND c.kind IN ('audio','repair','boundary','primary-repair','secondary-repair')))
    ORDER BY c.id LIMIT 65`,[workspaceId,scope.taskId,operation,token]);
  if(!chunks||chunks.rows.length>64)throw denied();
  for(const chunk of chunks.rows){
    if(referenceSpeechRequestKey({workspaceId,runId:chunk.runId,chunkId:chunk.id,kind:chunk.kind,attempts:chunk.attempts})===requestKey)return workspaceId;
  }
  throw denied();
}
