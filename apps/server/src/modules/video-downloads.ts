import type { FastifyInstance } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { workspaceUser, writerRoles, uuidSchema, HttpError } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { createDownloadBatch, getDownloadBatch, prepareManualUpload, completeManualUpload } from './video-download-service.js';
import { validatePublicVideoUrl } from '../infrastructure/video-ingest.js';

const batchParams={type:'object',required:['id'],properties:{id:uuidSchema},additionalProperties:false};
const jobParams={type:'object',required:['id','jobId'],properties:{id:uuidSchema,jobId:uuidSchema},additionalProperties:false};
export async function registerVideoDownloadRoutes(app:FastifyInstance){
 app.post<{Body:{requestKey:string;sourceIds:string[];productIds:string[]}}>('/api/v1/video-downloads',{
  schema:{body:{type:'object',required:['requestKey','sourceIds','productIds'],additionalProperties:false,properties:{requestKey:uuidSchema,sourceIds:{type:'array',minItems:1,maxItems:10,uniqueItems:true,items:{type:'string',minLength:1,maxLength:256}},productIds:{type:'array',maxItems:2000,uniqueItems:true,items:{type:'string',minLength:1,maxLength:256}}}}}
 },async(request,reply)=>{
  const user=await workspaceUser(request,writerRoles);
  const id=await createDownloadBatch(user.workspaceId,user.id,request.body.requestKey,request.body.sourceIds,request.body.productIds,request.requestId);
  reply.code(201); return ok(request,await getDownloadBatch(user.workspaceId,user.id,id));
 });
 app.get('/api/v1/video-downloads/active',async request=>{
  const user=await workspaceUser(request,writerRoles);
  const latest=await query<{id:string}>("SELECT b.id FROM video_download_batches b WHERE b.workspace_id=$1 AND b.created_by=$2 AND b.acknowledged_at IS NULL AND COALESCE(b.selection->>'purpose','selection')<>'preview-upload' AND EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.batch_id=b.id AND j.status<>'cancelled') ORDER BY b.created_at DESC LIMIT 1",[user.workspaceId,user.id]);
  return ok(request,latest?.rows[0]?await getDownloadBatch(user.workspaceId,user.id,latest.rows[0].id):null);
 });
 app.get<{Params:{id:string}}>('/api/v1/video-downloads/:id',{schema:{params:batchParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string;jobId:string}}>('/api/v1/video-downloads/:id/jobs/:jobId/retry',{schema:{params:jobParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  const result=await query("UPDATE video_download_jobs SET status='queued',mode=CASE WHEN mode='browser' THEN 'resolve' ELSE mode END,error_message=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND batch_id=$2 AND workspace_id=$3 AND status='failed' RETURNING id",[request.params.jobId,request.params.id,user.workspaceId]);
  if(!result?.rowCount)throw new HttpError(409,'DOWNLOAD_JOB_NOT_RETRYABLE','只能重试失败的下载任务');
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string;jobId:string};Body:{url:string}}>('/api/v1/video-downloads/:id/jobs/:jobId/download-url',{
  schema:{params:jobParams,body:{type:'object',required:['url'],additionalProperties:false,properties:{url:{type:'string',minLength:1,maxLength:8192}}}}
 },async request=>{
  const user=await workspaceUser(request,writerRoles);await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  const url=request.body.url.trim();
  try{await validatePublicVideoUrl(url);}catch{throw new HttpError(422,'DOWNLOAD_URL_INVALID','请填写可从公网访问的 HTTP/HTTPS 视频文件直链，不能使用本机或内网地址');}
  const updated=await query("UPDATE video_download_jobs SET download_url=$4,mode='direct',status='queued',error_message=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND batch_id=$2 AND id=$3 AND status IN ('failed','queued','awaiting_rpa') RETURNING id",[user.workspaceId,request.params.id,request.params.jobId,url]);
  if(!updated?.rowCount)throw new HttpError(409,'DOWNLOAD_JOB_BUSY','该素材正在处理中或已经完成');
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string}}>('/api/v1/video-downloads/:id/acknowledge',{schema:{params:batchParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);const batch=await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  if(!batch.ready)throw new HttpError(409,'DOWNLOAD_BATCH_NOT_READY','所选原视频尚未全部下载校验完成');
  await query('UPDATE video_download_batches SET acknowledged_at=now() WHERE id=$1 AND workspace_id=$2 AND created_by=$3',[request.params.id,user.workspaceId,user.id]);
  return ok(request,{id:request.params.id});
 });
 app.post<{Params:{id:string}}>('/api/v1/video-downloads/:id/cancel',{schema:{params:batchParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  await query("UPDATE video_download_jobs SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE batch_id=$1 AND workspace_id=$2 AND status NOT IN ('succeeded','cancelled')",[request.params.id,user.workspaceId]);
  await query('UPDATE video_download_batches SET acknowledged_at=now() WHERE id=$1',[request.params.id]);
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string;jobId:string}}>('/api/v1/video-downloads/:id/jobs/:jobId/upload-url',{schema:{params:jobParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);return ok(request,await prepareManualUpload(user.workspaceId,user.id,request.params.id,request.params.jobId));
 });
 app.post<{Params:{id:string;jobId:string};Body:{token:string}}>('/api/v1/video-downloads/:id/jobs/:jobId/complete',{
  schema:{params:jobParams,body:{type:'object',required:['token'],additionalProperties:false,properties:{token:uuidSchema}}}
 },async request=>{
  const user=await workspaceUser(request,writerRoles);
  await completeManualUpload(user.workspaceId,user.id,request.params.id,request.params.jobId,request.body.token);
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string;jobId:string};Body:{token:string}}>('/api/v1/video-downloads/:id/jobs/:jobId/upload-failed',{
  schema:{params:jobParams,body:{type:'object',required:['token'],additionalProperties:false,properties:{token:uuidSchema}}}
 },async request=>{
  const user=await workspaceUser(request,writerRoles); await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  await query("UPDATE video_download_jobs SET status='failed',error_message='文件上传中断，请重试或补传',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND batch_id=$2 AND id=$3 AND lease_token=$4 AND status='uploading'",[user.workspaceId,request.params.id,request.params.jobId,request.body.token]);
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
}
