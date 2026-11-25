import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {PoolClient} from 'pg';
import {query,withTransaction} from '../infrastructure/postgres.js';
import {getSessionUser} from '../infrastructure/session.js';
import {HttpError,workspaceUser,platformUser,idParams,uuidSchema,audit} from '../infrastructure/http.js';
import {insertOutboxEvent,type OutboxEvent} from '../infrastructure/outbox/index.js';

import {ok} from '../types.js';

const closed=['resolved','rejected','withdrawn'];
const statuses=['pending','processing','needs-info','awaiting-confirmation',...closed];
const categories=['billing','generation','partial','playback','content','other'];
const text={type:'string',minLength:2,maxLength:3000};
const requestKey={requestKey:uuidSchema};
const attachmentSchema={type:'array',maxItems:3,uniqueItems:true,items:uuidSchema};
const pageSchema={type:'object',additionalProperties:false,properties:{page:{type:'integer',minimum:1,maximum:100000,default:1},status:{type:'string',enum:statuses},category:{type:'string',enum:categories},taskId:uuidSchema,assigneeId:uuidSchema,errorCode:{type:'string',maxLength:100},from:{type:'string',format:'date-time'},to:{type:'string',format:'date-time'}}};
type Filters={page:number;status?:string;category?:string;taskId?:string;assigneeId?:string;errorCode?:string;from?:string;to?:string};
async function account(request:FastifyRequest){const user=await getSessionUser(request);if(!user)throw new HttpError(401,'UNAUTHENTICATED');return user;}
export function appealSafeText(value:unknown,max=3000):string {
  return typeof value==='string'?value.replace(/https?:\/\/[^\s]+/gi,'[地址已隐藏]').replace(/\b(?:sk-|Bearer\s+)[\w.-]+/gi,'[凭据已隐藏]').replace(/(api[_-]?key|authorization|password|secret|token)\s*[:=]\s*[^\s,;]+/gi,'$1=[已隐藏]').slice(0,max):'';
}
async function evidence(client:PoolClient,taskId:string,workspaceId:string){
  const task=(await client.query('SELECT id,status,task_type,progress,error_code,parameters,provider_result,updated_at FROM generation_tasks WHERE id=$1 AND workspace_id=$2',[taskId,workspaceId])).rows[0];
  const shots=(await client.query("SELECT s.variant_index AS variant,s.shot_index AS shot,s.provider_job_id AS \"providerJobId\",s.asset_id AS \"assetId\",a.status,a.deleted_at IS NOT NULL AS deleted FROM fission_original_shots s LEFT JOIN assets a ON a.id=s.asset_id AND a.workspace_id=s.workspace_id WHERE s.task_id=$1 AND s.workspace_id=$2 ORDER BY s.variant_index,s.shot_index",[taskId,workspaceId])).rows;
  const events=(await client.query('SELECT action,from_status,to_status,created_at FROM generation_task_events WHERE task_id=$1 ORDER BY created_at DESC LIMIT 100',[taskId])).rows;
  const attempt=task.provider_result?.metadata?.videoAttempt??{};
  const board=task.parameters?.aiStructuredOutput;
  return {capturedAt:new Date().toISOString(),task:{id:task.id,status:task.status,type:task.task_type,progress:task.progress,errorCode:task.error_code,updatedAt:task.updated_at},
    shots:shots.map(shot=>({...shot,providerJobId:appealSafeText(shot.providerJobId,200)})),events,
    attempt:Object.fromEntries(['stage','model','httpStatus','upstreamCode','upstreamRequestId'].map(key=>[key,typeof attempt[key]==='number'?attempt[key]:appealSafeText(attempt[key],200)])),
    storyboard:board&&typeof board==='object'?{title:appealSafeText(board.title,200),shots:Array.isArray(board.shots)?board.shots.slice(0,100).map((shot:Record<string,unknown>)=>Object.fromEntries(['index','visual','voiceover','subtitle','videoPrompt'].map(key=>[key,typeof shot[key]==='number'?shot[key]:appealSafeText(shot[key])]))):[]}:null,
    fee:{status:'pending',source:'manual',note:'任务确认不是算力扣费凭证，等待算力账本核对'}};
}
async function attachments(client:PoolClient,ids:string[],workspaceId:string,userId:string){
  if(!ids.length)return;
  const result=await client.query("SELECT id FROM assets WHERE id=ANY($1::uuid[]) AND workspace_id=$2 AND status='ready' AND deleted_at IS NULL AND mime_type IN ('image/png','image/jpeg','image/webp') AND byte_size<=5242880 AND (COALESCE(metadata->>'kind','')<>'appeal-private' OR metadata->>'ownerUserId'=$3)",[ids,workspaceId,userId]);
  if(result.rowCount!==ids.length)throw new HttpError(400,'APPEAL_ATTACHMENT_INVALID','截图需为当前企业内可用的 PNG、JPEG 或 WebP，单张不超过 5 MB');
}
async function event(client:PoolClient,appeal:any,actorId:string,action:string,message:string,key:string,isPublic=true,assets:string[]=[]){
  if(assets.length&&Number((await client.query('SELECT count(*) FROM appeal_attachments WHERE appeal_id=$1',[appeal.id])).rows[0].count)+assets.length>3)throw new HttpError(400,'APPEAL_ATTACHMENT_LIMIT','每个工单最多上传 3 张截图');
  const row=(await client.query('INSERT INTO appeal_events(appeal_id,actor_id,action,message,request_key,public) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[appeal.id,actorId,action,appealSafeText(message),key,isPublic])).rows[0];
  for(const assetId of assets)await client.query('INSERT INTO appeal_attachments(appeal_id,event_id,asset_id) VALUES($1,$2,$3)',[appeal.id,row.id,assetId]);
  if(isPublic)await insertOutboxEvent(client,{workspaceId:appeal.workspace_id,topic:'appeal-notifications',eventType:'appeal.updated',idempotencyKey:row.id,payload:{eventId:row.id}});
  return row;
}
export async function deliverAppealNotification(input:OutboxEvent){
  await withTransaction(async client=>{
    // Resolve recipients from the trusted event, never from arbitrary outbox payload fields.
    const row=(await client.query('SELECT e.id,e.action,e.public,a.id AS appeal_id,a.user_id FROM appeal_events e JOIN generation_appeals a ON a.id=e.appeal_id WHERE e.id=$1 AND a.workspace_id=$2',[input.payload?.eventId,input.workspaceId])).rows[0];
    if(!row?.public)return;
    const title=row.action==='submitted'?'申诉已提交':row.action==='resolved'?'申诉已解决':row.action==='billing'?'申诉费用核对已更新':'申诉进度已更新';
    await client.query('INSERT INTO user_notifications(user_id,event_id,appeal_id,title) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,event_id) DO NOTHING',[row.user_id,row.id,row.appeal_id,title]);
  });
}
async function detail(client:PoolClient,id:string,userId:string,admin=false,currentWorkspace:string|null=null){
  const row=(await client.query('SELECT * FROM generation_appeals WHERE id=$1'+(admin?'':' AND user_id=$2'),admin?[id]:[id,userId])).rows[0];
  if(!row)throw new HttpError(404,'APPEAL_NOT_FOUND');
  const events=(await client.query('SELECT id,action,message,public,created_at AS "createdAt" FROM appeal_events WHERE appeal_id=$1'+(admin?'':' AND public')+' ORDER BY created_at,id',[id])).rows;
  const canAccessTask=currentWorkspace===row.workspace_id&&Boolean((await client.query("SELECT 1 FROM sessions s JOIN memberships m ON m.workspace_id=s.workspace_id AND m.user_id=s.user_id JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id WHERE s.user_id=$1 AND s.workspace_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND m.status='active' AND o.status='active'",[userId,row.workspace_id])).rowCount);
  const media=(await client.query('SELECT x.event_id AS "eventId",x.asset_id AS "assetId" FROM appeal_attachments x JOIN appeal_events e ON e.id=x.event_id JOIN assets a ON a.id=x.asset_id AND a.workspace_id=$2 WHERE x.appeal_id=$1 AND a.deleted_at IS NULL AND a.status=\'ready\' AND ($3 OR e.public)',[id,row.workspace_id,admin])).rows;
  const usage=(await client.query('SELECT id,status,amount::text,unit,verified_at AS "verifiedAt"'+(admin?',attempt_key,compute_account,provider_job_id,ledger_id,evidence_reference':'')+' FROM compute_usage_records WHERE appeal_id=$1 ORDER BY created_at',[id])).rows;
  const adjustments=(await client.query('SELECT id,usage_id AS "usageId",amount::text,status,note,updated_at AS "updatedAt"'+(admin?',external_reference AS "externalReference",request_key AS "requestKey"':'')+' FROM appeal_adjustments WHERE appeal_id=$1 ORDER BY created_at',[id])).rows;
  const batch=canAccessTask?(await client.query('SELECT batch_id AS "batchId",item_id AS "itemId" FROM fission_batch_tasks WHERE task_id=$1 LIMIT 1',[row.task_id])).rows[0]:undefined;
  return {id:row.id,taskId:row.task_id,category:row.category,description:row.description,status:row.status,version:row.version,assigneeId:row.assignee_id,createdAt:row.created_at,updatedAt:row.updated_at,events,usage,adjustments,canAccessTask,
    taskLink:canAccessTask?'/generation-tasks?taskId='+row.task_id:null,batch:batch??null,
    attachments:admin||canAccessTask?media:[],...(admin?{canManageFinance:Boolean((await client.query('SELECT 1 FROM platform_billing_operators WHERE user_id=$1',[userId])).rowCount),evidence:row.evidence,evidenceHistory:(await client.query('SELECT id,created_at AS "createdAt",evidence FROM appeal_evidence_snapshots WHERE appeal_id=$1 ORDER BY created_at',[id])).rows}:{}),feeMode:'manual'};
}

export async function registerGenerationAppealRoutes(app:FastifyInstance){
  app.post<{Body:{taskId:string;category:string;description:string;requestKey:string;attachmentIds?:string[]}}>('/api/v1/my/appeals',{schema:{body:{type:'object',additionalProperties:false,required:['taskId','category','description','requestKey'],properties:{taskId:uuidSchema,category:{enum:categories},description:{...text,minLength:5},...requestKey,attachmentIds:attachmentSchema}}}},async request=>{
    const user=await workspaceUser(request),body=request.body;
    if(body.description.trim().length<5)throw new HttpError(400,'APPEAL_DESCRIPTION_REQUIRED','问题说明至少填写 5 个有效字符');
    return ok(request,await withTransaction(async client=>{
      // Serializing per owner prevents two distinct submit keys opening duplicate active cases.
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[user.id]);
      const existing=(await client.query('SELECT id,request_key,task_id,category,description FROM generation_appeals WHERE user_id=$1 AND (request_key=$2 OR (task_id=$3 AND status<>ALL($4::text[]))) ORDER BY created_at DESC LIMIT 1',[user.id,body.requestKey,body.taskId,closed])).rows[0];
      if(existing){
        if(existing.request_key===body.requestKey&&(existing.task_id!==body.taskId||existing.category!==body.category||existing.description!==body.description.trim()))throw new HttpError(409,'APPEAL_REQUEST_KEY_CONFLICT','同一提交标识不能对应不同的申诉内容');
        return detail(client,existing.id,user.id,false,user.workspaceId);
      }
      const task=(await client.query('SELECT id FROM generation_tasks WHERE id=$1 AND workspace_id=$2 AND created_by=$3',[body.taskId,user.workspaceId,user.id])).rows[0];
      if(!task)throw new HttpError(404,'TASK_NOT_FOUND');
      await attachments(client,body.attachmentIds??[],user.workspaceId,user.id);
      const row=(await client.query('INSERT INTO generation_appeals(user_id,workspace_id,task_id,category,description,request_key,evidence) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *',[user.id,user.workspaceId,body.taskId,body.category,body.description.trim(),body.requestKey,JSON.stringify(await evidence(client,body.taskId,user.workspaceId))])).rows[0];
      await client.query('INSERT INTO appeal_evidence_snapshots(appeal_id,captured_by,evidence) VALUES($1,$2,$3::jsonb)',[row.id,user.id,JSON.stringify(row.evidence)]);
      await event(client,row,user.id,'submitted','申诉已提交，等待受理',body.requestKey,true,body.attachmentIds);
      await audit(client,user.workspaceId,user.id,'appeal.submitted','generation_appeal',row.id,request.requestId);
      return detail(client,row.id,user.id,false,user.workspaceId);
    }));
  });
  for(const admin of [false,true]){
    const base=admin?'/api/v1/platform/generation-appeals':'/api/v1/my/appeals';
    app.get<{Querystring:Filters}>(base,{schema:{querystring:pageSchema}},async request=>{
      const user=admin?await platformUser(request):await account(request),f=request.query;
      const values=[admin?null:user.id,f.status??null,f.category??null,f.taskId??null,f.assigneeId??null,f.errorCode??null,f.from??null,f.to??null];
      const where=' WHERE ($1::uuid IS NULL OR user_id=$1) AND ($2::text IS NULL OR status=$2) AND ($3::text IS NULL OR category=$3) AND ($4::uuid IS NULL OR task_id=$4) AND ($5::uuid IS NULL OR assignee_id=$5) AND ($6::text IS NULL OR evidence->\'task\'->>\'errorCode\'=$6) AND ($7::timestamptz IS NULL OR created_at>=$7) AND ($8::timestamptz IS NULL OR created_at<=$8)';
      const items=(await query('SELECT id,task_id AS "taskId",category,status,version,assignee_id AS "assigneeId",created_at AS "createdAt",updated_at AS "updatedAt" FROM generation_appeals'+where+' ORDER BY updated_at DESC,id LIMIT 20 OFFSET $9',[...values,(f.page-1)*20]))?.rows??[];
      const total=Number((await query('SELECT count(*) FROM generation_appeals'+where,values))?.rows[0].count??0);
      return ok(request,{items,total,page:f.page});
    });
    app.get<{Params:{id:string}}>(base+'/:id',{schema:{params:idParams}},async request=>{const user=admin?await platformUser(request):await account(request);return ok(request,await withTransaction(client=>detail(client,request.params.id,user.id,admin,user.workspaceId)));});
    app.post<{Params:{id:string};Body:{action:string;message:string;version:number;requestKey:string;attachmentIds?:string[]}}>(base+'/:id/events',{schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['action','message','version','requestKey'],properties:{action:{enum:admin?['processing','needs-info','awaiting-confirmation','rejected','reply','internal','assign','refresh-evidence']:['supplement','confirm','reopen','withdraw']},message:text,version:{type:'integer',minimum:1},...requestKey,attachmentIds:attachmentSchema}}}},async request=>{
      const user=admin?await platformUser(request):await account(request),body=request.body;
      if(body.message.trim().length<2)throw new HttpError(400,'APPEAL_MESSAGE_REQUIRED','处理说明不能为空');
      return ok(request,await withTransaction(async client=>{
        const row=(await client.query('SELECT * FROM generation_appeals WHERE id=$1'+(admin?'':' AND user_id=$2')+' FOR UPDATE',admin?[request.params.id]:[request.params.id,user.id])).rows[0];
        if(!row)throw new HttpError(404,'APPEAL_NOT_FOUND');
        if((await client.query('SELECT id FROM appeal_events WHERE appeal_id=$1 AND actor_id=$2 AND request_key=$3',[row.id,user.id,body.requestKey])).rowCount)return detail(client,row.id,user.id,admin,user.workspaceId);
        if(row.version!==body.version)throw new HttpError(409,'APPEAL_STALE','工单已更新，请刷新后操作');
        let next=row.status;
        if(admin){
          if(closed.includes(row.status)&&body.action!=='internal')throw new HttpError(409,'APPEAL_CLOSED','工单已关闭，请由用户申请复核');
          if(['processing','needs-info','awaiting-confirmation','rejected'].includes(body.action)){
            const allowed:Record<string,string[]>={processing:['pending','needs-info','awaiting-confirmation'], 'needs-info':['processing'],'awaiting-confirmation':['processing'],rejected:['pending','processing','needs-info']};
            if(!allowed[body.action].includes(row.status))throw new HttpError(409,'APPEAL_TRANSITION_INVALID','请先受理工单，再提交处理结论');
            if(['awaiting-confirmation','rejected'].includes(body.action)&&(await client.query("SELECT 1 FROM appeal_adjustments WHERE appeal_id=$1 AND status='pending'",[row.id])).rowCount)throw new HttpError(409,'APPEAL_ADJUSTMENT_PENDING','费用处理尚未完成，不能提交最终结论');
            next=body.action;
          }
        }else{
          if(['confirm','withdraw'].includes(body.action)&&(await client.query("SELECT 1 FROM appeal_adjustments WHERE appeal_id=$1 AND status='pending'",[row.id])).rowCount)throw new HttpError(409,'APPEAL_ADJUSTMENT_PENDING','费用处理尚未完成，暂不能关闭工单');
          if(body.action==='confirm'){
            if(row.status!=='awaiting-confirmation')throw new HttpError(409,'APPEAL_TRANSITION_INVALID');next='resolved';
          }else if(body.action==='reopen'){
            if(!['awaiting-confirmation','resolved','rejected'].includes(row.status))throw new HttpError(409,'APPEAL_TRANSITION_INVALID');
            if((await client.query('SELECT 1 FROM generation_appeals WHERE user_id=$1 AND task_id=$2 AND id<>$3 AND status<>ALL($4::text[])',[row.user_id,row.task_id,row.id,closed])).rowCount)throw new HttpError(409,'APPEAL_ALREADY_OPEN','该任务已有处理中工单，请在新工单补充');
            next='processing';
          }else{if(closed.includes(row.status))throw new HttpError(409,'APPEAL_CLOSED');if(body.action==='withdraw')next='withdrawn';else if(row.status==='needs-info')next='processing';}
        }
        if(body.attachmentIds?.length){
          const current=await workspaceUser(request);if(current.workspaceId!==row.workspace_id)throw new HttpError(403,'APPEAL_ATTACHMENT_WORKSPACE_DENIED');
          await attachments(client,body.attachmentIds,current.workspaceId,user.id);
        }
        await client.query('UPDATE generation_appeals SET status=$2,version=version+1,updated_at=now(),assignee_id=CASE WHEN $3 THEN $4 ELSE assignee_id END WHERE id=$1',[row.id,next,admin&&['assign','processing'].includes(body.action),user.id]);
        if(body.action==='refresh-evidence'){
          const snapshot=JSON.stringify(await evidence(client,row.task_id,row.workspace_id));
          await client.query('INSERT INTO appeal_evidence_snapshots(appeal_id,captured_by,evidence) VALUES($1,$2,$3::jsonb)',[row.id,user.id,snapshot]);
          await client.query('UPDATE generation_appeals SET evidence=$2::jsonb WHERE id=$1',[row.id,snapshot]);
        }
        await event(client,row,user.id,body.action==='confirm'?'resolved':body.action,body.message,body.requestKey,!['internal','assign','refresh-evidence'].includes(body.action),body.attachmentIds);
        await audit(client,row.workspace_id,user.id,'appeal.'+body.action,'generation_appeal',row.id,request.requestId);
        return detail(client,row.id,user.id,admin,user.workspaceId);
      }));
    });
  }
  app.get<{Querystring:{page:number;filter:string}}>('/api/v1/my/notifications',{schema:{querystring:{type:'object',additionalProperties:false,properties:{page:{type:'integer',minimum:1,maximum:100000,default:1},filter:{enum:['all','unread','appeal'],default:'all'}}}}},async request=>{
    const user=await account(request),{page,filter}=request.query;
    const items=(await query('SELECT id,appeal_id AS "appealId",title,read_at AS "readAt",created_at AS "createdAt" FROM user_notifications WHERE user_id=$1 AND ($2<>\'unread\' OR read_at IS NULL) ORDER BY created_at DESC,id LIMIT 20 OFFSET $3',[user.id,filter,(page-1)*20]))?.rows??[];
    const counts=(await query('SELECT count(*)::int AS total,count(*) FILTER(WHERE read_at IS NULL)::int AS unread FROM user_notifications WHERE user_id=$1',[user.id]))?.rows[0];
    return ok(request,{items,...counts,page});
  });
  app.post<{Body:{id?:string;all?:boolean}}>('/api/v1/my/notifications/read',{schema:{body:{type:'object',additionalProperties:false,properties:{id:uuidSchema,all:{type:'boolean'}},oneOf:[{required:['id'],not:{required:['all']}},{required:['all'],not:{required:['id']}}]}}},async request=>{
    const user=await account(request);if(!request.body.id&&!request.body.all)throw new HttpError(400,'INVALID_REQUEST');
    await query('UPDATE user_notifications SET read_at=COALESCE(read_at,now()) WHERE user_id=$1 AND ($2::uuid IS NULL OR id=$2)',[user.id,request.body.id??null]);return ok(request,{saved:true});
  });
}

