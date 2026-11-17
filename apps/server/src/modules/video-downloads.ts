import type { FastifyInstance } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { workspaceUser, writerRoles, uuidSchema, HttpError } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { createDownloadBatch, getDownloadBatch, prepareManualUpload, completeManualUpload } from './video-download-service.js';
import { validatePublicVideoUrl } from '../infrastructure/video-ingest.js';
import { startBrowserDownloadAgent, startBrowserLoginAgent } from './video-download-browser-agent.js';
import { withDownloadActivation } from './video-download-activation.js';

const batchParams={type:'object',required:['id'],properties:{id:uuidSchema},additionalProperties:false};
const jobParams={type:'object',required:['id','jobId'],properties:{id:uuidSchema,jobId:uuidSchema},additionalProperties:false};
export async function registerVideoDownloadRoutes(app:FastifyInstance){
 app.post<{Body:{requestKey:string;sourceIds:string[];productIds:string[];purpose?:'selection'|'bulk'}}>('/api/v1/video-downloads',{
  schema:{body:{type:'object',required:['requestKey','sourceIds','productIds'],additionalProperties:false,properties:{requestKey:uuidSchema,purpose:{type:'string',enum:['selection','bulk']},sourceIds:{type:'array',minItems:1,maxItems:50,uniqueItems:true,items:{type:'string',minLength:1,maxLength:256}},productIds:{type:'array',maxItems:2000,uniqueItems:true,items:{type:'string',minLength:1,maxLength:256}}}}}
 },async(request,reply)=>{
  const user=await workspaceUser(request,writerRoles);
  const id=await createDownloadBatch(user.workspaceId,user.id,request.body.requestKey,request.body.sourceIds,request.body.productIds,request.requestId,request.body.purpose??'selection');
  let batch=await getDownloadBatch(user.workspaceId,user.id,id);
  if(batch.jobs.some(job=>job.mode==='browser'&&job.status==='awaiting_rpa')){
   await startBrowserDownloadAgent(user.workspaceId);
   batch=await getDownloadBatch(user.workspaceId,user.id,id);
  }
  reply.code(201); return ok(request,batch);
 });
 app.get('/api/v1/video-downloads/active',async request=>{
  const user=await workspaceUser(request,writerRoles);
  const latest=await query<{id:string}>("SELECT b.id FROM video_download_batches b WHERE b.workspace_id=$1 AND b.created_by=$2 AND b.acknowledged_at IS NULL AND COALESCE(b.selection->>'purpose','selection') IN ('selection','bulk') AND EXISTS (SELECT 1 FROM video_download_jobs j WHERE j.batch_id=b.id AND j.status<>'cancelled') ORDER BY EXISTS (SELECT 1 FROM video_download_jobs active_job WHERE active_job.batch_id=b.id AND active_job.status IN ('queued','awaiting_rpa','downloading','uploading','verifying')) DESC, b.created_at DESC LIMIT 1",[user.workspaceId,user.id]);
  return ok(request,latest?.rows[0]?await getDownloadBatch(user.workspaceId,user.id,latest.rows[0].id):null);
 });
 app.get('/api/v1/video-downloads/history',async request=>{
  const user=await workspaceUser(request,writerRoles);
  const history=await query(`SELECT b.id,b.created_at AS "createdAt",COALESCE(b.selection->>'purpose','selection') AS purpose,
    count(j.id)::int AS total,count(j.id) FILTER (WHERE j.status='succeeded')::int AS succeeded,
    count(j.id) FILTER (WHERE j.status='failed')::int AS failed,
    count(j.id) FILTER (WHERE j.status IN ('queued','awaiting_rpa','downloading','uploading','verifying'))::int AS active
   FROM video_download_batches b LEFT JOIN video_download_jobs j ON j.batch_id=b.id AND j.workspace_id=b.workspace_id
   WHERE b.workspace_id=$1 AND b.created_by=$2 AND COALESCE(b.selection->>'purpose','selection') IN ('selection','bulk')
   GROUP BY b.id ORDER BY b.created_at DESC,b.id DESC LIMIT 20`,[user.workspaceId,user.id]);
  return ok(request,history?.rows??[]);
 });
 app.get<{Params:{id:string}}>('/api/v1/video-downloads/:id',{schema:{params:batchParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string;jobId:string}}>('/api/v1/video-downloads/:id/jobs/:jobId/retry',{schema:{params:jobParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  const result=await withDownloadActivation(user.workspaceId,user.id,request.params.id,client=>client.query<{mode:string}>("UPDATE video_download_jobs SET status=CASE WHEN mode='browser' THEN 'awaiting_rpa' ELSE 'queued' END,error_message=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND batch_id=$2 AND workspace_id=$3 AND status='failed' RETURNING mode",[request.params.jobId,request.params.id,user.workspaceId]));
  if(!result?.rowCount)throw new HttpError(409,'DOWNLOAD_JOB_NOT_RETRYABLE','只能重试失败的下载任务');
  if(result.rows[0]?.mode==='browser')await startBrowserDownloadAgent(user.workspaceId);
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string}}>('/api/v1/video-downloads/:id/browser-login',{schema:{params:batchParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);const batch=await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  if(!batch.jobs.some(job=>job.mode==='browser'&&['awaiting_rpa','failed'].includes(job.status)))throw new HttpError(409,'BROWSER_LOGIN_NOT_REQUIRED','当前任务不需要浏览器登录');
  // A live agent refreshes its heartbeat every 10 seconds. Reuse it instead of
  // starting another Edge process after a page refresh or API restart.
  if(batch.browserAgent?.online)return ok(request,batch);
  const started=startBrowserLoginAgent(user.workspaceId);
  await query(`INSERT INTO video_download_agents(workspace_id,state,detail) VALUES($1,'login_required',$2)
    ON CONFLICT(workspace_id) DO UPDATE SET state='login_required',detail=EXCLUDED.detail,heartbeat_at=now()`,[user.workspaceId,started?'已打开专用 Edge，请在该窗口登录抖音后回到平台继续。':'专用 Edge 已打开，请在该窗口登录抖音后回到平台继续。']);
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string}}>('/api/v1/video-downloads/:id/browser-agent/start',{schema:{params:batchParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);const batch=await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  if(!batch.jobs.some(job=>job.mode==='browser'&&job.status==='awaiting_rpa'))throw new HttpError(409,'BROWSER_AGENT_NOT_REQUIRED','当前批次没有等待专用浏览器的任务');
  await startBrowserDownloadAgent(user.workspaceId);
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string}}>('/api/v1/video-downloads/:id/browser-login/continue',{schema:{params:batchParams}},async request=>{
  const user=await workspaceUser(request,writerRoles);await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  await withDownloadActivation(user.workspaceId,user.id,request.params.id,client=>client.query(`UPDATE video_download_jobs SET status='awaiting_rpa',error_message=NULL,lease_token=NULL,lease_until=NULL,updated_at=now()
    WHERE workspace_id=$1 AND batch_id=$2 AND mode='browser' AND status='failed'
      AND (error_message ILIKE '%登录%' OR error_message ILIKE '%login%')`,[user.workspaceId,request.params.id]));
  await query(`INSERT INTO video_download_agents(workspace_id,state,detail) VALUES($1,'login_confirmed','已确认登录，正在恢复下载任务。')
    ON CONFLICT(workspace_id) DO UPDATE SET state='login_confirmed',detail=EXCLUDED.detail,heartbeat_at=now()`,[user.workspaceId]);
  await startBrowserDownloadAgent(user.workspaceId,{ignoreHeartbeat:true});
  return ok(request,await getDownloadBatch(user.workspaceId,user.id,request.params.id));
 });
 app.post<{Params:{id:string;jobId:string};Body:{url:string}}>('/api/v1/video-downloads/:id/jobs/:jobId/download-url',{
  schema:{params:jobParams,body:{type:'object',required:['url'],additionalProperties:false,properties:{url:{type:'string',minLength:1,maxLength:8192}}}}
 },async request=>{
  const user=await workspaceUser(request,writerRoles);await getDownloadBatch(user.workspaceId,user.id,request.params.id);
  const url=request.body.url.trim();
  try{await validatePublicVideoUrl(url);}catch{throw new HttpError(422,'DOWNLOAD_URL_INVALID','请填写可从公网访问的 HTTP/HTTPS 视频文件直链，不能使用本机或内网地址');}
  const updated=await withDownloadActivation(user.workspaceId,user.id,request.params.id,client=>client.query("UPDATE video_download_jobs SET download_url=$4,mode='direct',status='queued',error_message=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND batch_id=$2 AND id=$3 AND status IN ('failed','queued','awaiting_rpa') RETURNING id",[user.workspaceId,request.params.id,request.params.jobId,url]));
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
