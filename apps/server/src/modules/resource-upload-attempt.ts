import type { PoolClient } from 'pg';
import { query } from '../infrastructure/postgres.js';
import { HttpError } from '../infrastructure/http.js';

export type UploadAttempt={workspaceId:string;userId:string;operation:'asset-register'|'material-register';id:string;body:unknown};
export function uploadAttemptId(header:unknown){
  if(header===undefined)return undefined;
  if(typeof header!=='string'||!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(header))throw new HttpError(400,'INVALID_UPLOAD_ATTEMPT');
  return header;
}
async function read(attempt:UploadAttempt,run:typeof query){
  const result=await run<{response:Record<string,unknown>;matches:boolean}>(
    'SELECT response,request=$5::jsonb AS matches FROM resource_upload_attempts WHERE workspace_id=$1 AND user_id=$2 AND operation=$3 AND attempt_id=$4',
    [attempt.workspaceId,attempt.userId,attempt.operation,attempt.id,JSON.stringify(attempt.body)]);
  const row=result?.rows[0];
  if(row&&!row.matches)throw new HttpError(409,'UPLOAD_ATTEMPT_CONFLICT','本次上传的登记参数已变化，请重新选择文件');
  return row?.response;
}
export const replayUploadAttempt=(attempt:UploadAttempt)=>read(attempt,query);
export async function commitUploadAttempt(client:PoolClient,attempt:UploadAttempt,commit:()=>Promise<Record<string,unknown>>){
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[JSON.stringify([attempt.workspaceId,attempt.userId,attempt.operation,attempt.id])]);
  const replay=await read(attempt,client.query.bind(client) as typeof query);
  if(replay)return replay;
  const response=await commit();
  await client.query('INSERT INTO resource_upload_attempts(workspace_id,user_id,operation,attempt_id,request,response) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
    [attempt.workspaceId,attempt.userId,attempt.operation,attempt.id,JSON.stringify(attempt.body),JSON.stringify(response)]);
  return response;
}
