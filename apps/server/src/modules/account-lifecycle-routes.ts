import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError, audit, platformUser, uuidSchema } from '../infrastructure/http.js';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { getSessionUser, hasSessionCookie, readCsrfCookie } from '../infrastructure/session.js';
import { verifyPassword } from '../infrastructure/password.js';
import { ok } from '../types.js';
import { assertActiveAccount, assertPlatformActor, closurePreview, governanceCase, lifecycleJob, lockAccountLifecycle } from './account-lifecycle.js';
import { issueAccountEmailCode, RegistrationEmailDeliveryError, verifyRegistrationEmailCode } from './auth/email-verification.js';
import { encryptSecret } from './settings/secrets.js';
import { closureProgress, closureProgressList, ensureCleanupReviews } from './account-lifecycle-progress.js';
import { assertClosureLedgerAccess, recordClosureEvent } from '../infrastructure/account-closure-access.js';

const hash = (value:string) => createHash('sha256').update(value).digest('hex');
const body = (properties:Record<string,unknown>,required:string[]) => ({type:'object',additionalProperties:false,properties,required});
const password={type:'string',minLength:1,maxLength:1024};
const email={type:'string',minLength:3,maxLength:254};

function csrf(request:FastifyRequest) {
  if (hasSessionCookie(request) && (!readCsrfCookie(request) || request.headers['x-csrf-token']!==readCsrfCookie(request))) {
    throw new HttpError(403,'CSRF_TOKEN_INVALID','安全验证已失效，请刷新后重试');
  }
}

async function authenticated(request:FastifyRequest) {
  const user=await getSessionUser(request);
  if(!user) throw new HttpError(401,'UNAUTHENTICATED','请重新登录');
  return user;
}

export function registerAccountLifecycleRoutes(app:FastifyInstance) {
  const attempts=new Map<string,{count:number;until:number}>();
  function limit(request:FastifyRequest) {
    const now=Date.now();
    for(const [key,value] of attempts) if(value.until<=now) attempts.delete(key);
    const value=attempts.get(request.ip)??{count:0,until:now+600000};
    if(value.count>=10 || (!attempts.has(request.ip)&&attempts.size>=10000)) throw new HttpError(429,'ACCOUNT_RATE_LIMITED','操作过于频繁，请稍后重试');
    value.count++;attempts.set(request.ip,value);
  }
  app.get('/api/auth/account/closure-preview',async(request,reply)=>{
    reply.header('cache-control','no-store');
    const user=await authenticated(request);
    return ok(request,await withTransaction(client=>closurePreview(client,user.id)));
  });
  app.get('/api/v1/enterprise/leave-preview',async request=>{
    const user=await authenticated(request);
    const preview=await withTransaction(client=>closurePreview(client,user.id));
    const membership=(await query<{role:string}>("SELECT role FROM memberships WHERE user_id=$1 AND workspace_id=$2 AND status='active'",[user.id,user.workspaceId]))?.rows[0];
    return ok(request,{...preview,blockers:preview.blockers.filter(item=>item.code!=='PLATFORM_HANDOVER_REQUIRED'),workspaceId:user.workspaceId,platformIdentity:user.isPlatformAdmin,requiresPassword:['tenant_admin','platform_admin'].includes(membership?.role??'')});
  });
  app.post('/api/auth/account/leave-assistance',async request=>{
    csrf(request);const user=await authenticated(request);
    const id=await withTransaction(async client=>{
      await lockAccountLifecycle(client);await assertActiveAccount(client,user.id);
      return governanceCase(client,user.id,user.workspaceId,'leave_assistance','用户申请平台协助退出企业或交接职责');
    });
    return ok(request,{id,submitted:true});
  });

  type Credentials={email:string;currentPassword:string};
  async function credentialUser(request:FastifyRequest<{Body:Credentials}>) {
    csrf(request);limit(request);
    const target=(await query<{id:string;email:string;passwordHash:string|null}>(
      `SELECT id,email,password_hash AS "passwordHash" FROM users WHERE lower(email)=lower($1) AND lifecycle_status='active'`,[request.body.email.trim()]))?.rows[0];
    if(!target || !await verifyPassword(request.body.currentPassword,target.passwordHash)) throw new HttpError(400,'INVALID_CREDENTIALS','邮箱或当前密码不正确');
    await assertClosureLedgerAccess(target.id);
    const session=await getSessionUser(request);
    if(session&&session.id!==target.id) throw new HttpError(409,'ACCOUNT_MISMATCH','请使用当前登录账号申请注销');
    return target;
  }
  app.post<{Body:Credentials}>('/api/auth/account/closure-preview',{schema:{body:body({email,currentPassword:password},['email','currentPassword'])}},async request=>{
    const user=await credentialUser(request);
    return ok(request,await withTransaction(client=>closurePreview(client,user.id)));
  });
  app.post<{Body:Credentials}>('/api/auth/account/closure-assistance',{schema:{body:body({email,currentPassword:password},['email','currentPassword'])}},async request=>{
    const user=await credentialUser(request);
    const id=await withTransaction(async client=>{
      await lockAccountLifecycle(client);await assertActiveAccount(client,user.id,true);
      const id=await governanceCase(client,user.id,null,'closure_review','用户验证账号后申请平台协助处理注销交接或其他阻塞');
      await audit(client,null,user.id,'account.closure.assistance','user',user.id,request.requestId);
      return id;
    });return ok(request,{id,submitted:true});
  });
  app.post<{Body:Credentials}>('/api/auth/account/closure-verification-code',{schema:{body:body({email,currentPassword:password},['email','currentPassword'])}},async(request,reply)=>{
    if(process.env.ACCOUNT_CLOSURE_ENABLED!=='true') throw new HttpError(503,'ACCOUNT_CLOSURE_DISABLED','账号注销暂未开放，请联系平台管理员');
    const user=await credentialUser(request);
    const preview=await withTransaction(client=>closurePreview(client,user.id));
    if(!preview.canClose) throw new HttpError(409,preview.blockers[0].code,preview.blockers[0].message);
    try {
      const result=await issueAccountEmailCode(user.email,request.ip,{purpose:'account_closure',userId:user.id,currentEmail:user.email});
      if(result.kind==='rate_limited') {reply.header('retry-after',result.retryAfterSeconds);throw new HttpError(429,'EMAIL_CODE_RATE_LIMITED','请稍后重新获取验证码');}
      if(result.kind!=='sent') throw new HttpError(503,'EMAIL_SERVICE_NOT_CONFIGURED','邮箱验证服务不可用，请联系平台管理员');
      return ok(request,result);
    } catch(error) {
      if(error instanceof RegistrationEmailDeliveryError) throw new HttpError(502,'EMAIL_DELIVERY_FAILED','验证码发送失败，请稍后重试');
      throw error;
    }
  });
  app.post<{Body:Credentials & {verificationCode:string;confirmation:string;resultToken:string;commandKey:string}}>('/api/auth/account/closure',{
    schema:{body:body({email,currentPassword:password,verificationCode:{type:'string',pattern:'^[0-9]{6}$'},confirmation:{type:'string',const:'注销账号'},
      resultToken:{type:'string',minLength:32,maxLength:128,pattern:'^[A-Za-z0-9_-]+$'},commandKey:uuidSchema},['email','currentPassword','verificationCode','confirmation','resultToken','commandKey'])},
  },async(request,reply)=>{
    if(process.env.ACCOUNT_CLOSURE_ENABLED!=='true') throw new HttpError(503,'ACCOUNT_CLOSURE_DISABLED','账号注销暂未开放，请联系平台管理员');
    csrf(request);
    const previous=(await query<{id:string}>("SELECT id FROM account_lifecycle_jobs WHERE kind='closure' AND payload->>'commandKey'=$1 AND payload->>'resultHash'=$2",[request.body.commandKey,hash(request.body.resultToken)]))?.rows[0];
    if(previous)return ok(request,{id:previous.id,status:'closure_pending'});
    const user=await credentialUser(request);
    const result=await withTransaction(async client=>{
      await lockAccountLifecycle(client);
      const replay=(await client.query<{id:string}>("SELECT id FROM account_lifecycle_jobs WHERE kind='closure' AND payload->>'commandKey'=$1 AND payload->>'resultHash'=$2",[request.body.commandKey,hash(request.body.resultToken)])).rows[0];
      if(replay)return{id:replay.id,status:'closure_pending'};
      await assertActiveAccount(client,user.id,true);
      const preview=await closurePreview(client,user.id);
      if(!preview.canClose) throw new HttpError(409,preview.blockers[0].code,preview.blockers[0].message);
      const current=(await client.query<{email:string;password_hash:string}>('SELECT email,password_hash FROM users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];
      if(current.email!==user.email || !await verifyPassword(request.body.currentPassword,current.password_hash)) throw new HttpError(409,'ACCOUNT_CHANGED','账号信息已变化，请重新验证');
      const verified=await verifyRegistrationEmailCode(client,user.email,request.body.verificationCode,{purpose:'account_closure',userId:user.id,currentEmail:user.email});
      if(verified.kind!=='valid') return {invalid:true as const};
      await client.query("UPDATE users SET lifecycle_status='closure_pending',closure_requested_at=now(),updated_at=now() WHERE id=$1",[user.id]);
      await client.query("UPDATE memberships SET status='removed' WHERE user_id=$1 AND status<>'removed'",[user.id]);
      await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[user.id]);
      await client.query('UPDATE registration_email_verification_codes SET consumed_at=now() WHERE subject_user_id=$1 AND consumed_at IS NULL',[user.id]);
      await lifecycleJob(client,user.id,'access_cleanup',{reason:'ACCOUNT_CLOSURE_PENDING'});
      const id=await lifecycleJob(client,user.id,'closure',{resultHash:hash(request.body.resultToken),commandKey:request.body.commandKey,recipient:encryptSecret(user.email)});
      await ensureCleanupReviews(client,user.id);
      await lifecycleJob(client,user.id,'notification',{recipient:encryptSecret(user.email),subject:'注销申请已受理',text:'你的账号已停止使用，正在处理注销。企业共享资源及必要历史记录不会随个人账号删除。'});
      await audit(client,null,user.id,'account.closure.requested','user',user.id,request.requestId);
      await recordClosureEvent(client,user.id,id,'requested');
      return {id,status:'closure_pending'};
    });
    if('invalid' in result) throw new HttpError(400,'EMAIL_CODE_INVALID','验证码无效或已过期，请重新获取');
    reply.header('set-cookie',['ld_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0','ld_csrf=; SameSite=Lax; Path=/; Max-Age=0']);
    return ok(request,result);
  });
  app.post<{Body:{id?:string;commandKey?:string;resultToken:string}}>('/api/auth/account/closure-result',{schema:{body:{...body({id:uuidSchema,commandKey:uuidSchema,resultToken:{type:'string',minLength:32,maxLength:128}},['resultToken']),anyOf:[{required:['id']},{required:['commandKey']}]}}},async(request,reply)=>{
    csrf(request);reply.header('cache-control','no-store');
    const result=await withTransaction(async client=>{
      const receipt=(await client.query<{id:string}>(
      `SELECT j.id FROM account_lifecycle_jobs j
        WHERE ($1::uuid IS NOT NULL AND j.id=$1 OR $3::text IS NOT NULL AND j.payload->>'commandKey'=$3) AND j.kind='closure' AND j.payload->>'resultHash'=$2
          AND (j.completed_at IS NULL OR j.completed_at>now()-interval '30 days')`,[request.body.id??null,hash(request.body.resultToken),request.body.commandKey??null])).rows[0];
      return receipt ? closureProgress(client,receipt.id) : null;
    });
    if(!result) throw new HttpError(404,'CLOSURE_NOT_FOUND','找不到对应注销申请');
    return ok(request,result);
  });

  app.get<{Params:{userId:string}}>('/api/v1/admin/users/:userId/impact',{schema:{params:body({userId:uuidSchema},['userId'])}},async request=>{
    await platformUser(request);
    return ok(request,await withTransaction(async client=>{
      const user=(await client.query<{lifecycleStatus:string}>("SELECT lifecycle_status AS \"lifecycleStatus\" FROM users WHERE id=$1",[request.params.userId])).rows[0];
      if(!user)throw new HttpError(404,'ACCOUNT_NOT_FOUND','账号不存在');
      const preview=await closurePreview(client,request.params.userId);
      const memberships=(await client.query("SELECT o.name,m.role,m.status FROM memberships m JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id WHERE m.user_id=$1 AND m.status<>'removed' ORDER BY m.created_at",[request.params.userId])).rows;
      return{...user,tasks:preview.tasks,memberships};
    }));
  });
  app.get('/api/v1/platform/account-governance',async request=>{
    await platformUser(request);
    const cases=(await query(`SELECT c.*,u.display_name AS "displayName",o.name AS "enterpriseName" FROM account_governance_cases c
      JOIN users u ON u.id=c.user_id LEFT JOIN workspaces w ON w.id=c.workspace_id LEFT JOIN organizations o ON o.id=w.organization_id
      WHERE c.status='open' ORDER BY c.created_at DESC LIMIT 100`))?.rows??[];
    const jobs=(await query(
      `SELECT id,kind,status,attempts,last_error,created_at,revision,notification_state AS "notificationState",'<account-'||id::text||'@notifications.longdao.invalid>' AS "messageId",(created_at>=now()-interval '7 days' AND payload ? 'recipient') AS "canResend" FROM account_lifecycle_jobs WHERE status='failed' OR (kind='notification' AND notification_state='submitting') ORDER BY created_at LIMIT 100`))?.rows??[];
    const reviews=(await query(`SELECT id,user_id AS "userId",scope,status,outcome,evidence_ref AS "evidenceRef",revision FROM account_cleanup_reviews ORDER BY (status='pending') DESC,created_at DESC,id LIMIT 100`))?.rows??[];
    const closures=await withTransaction(client=>closureProgressList(client));
    return ok(request,{cases,jobs,reviews,closures});
  });
  app.post<{Body:{email:string;currentPassword:string}}>('/api/v1/platform/platform-role/handover',{schema:{body:body({email,currentPassword:password},['email','currentPassword'])}},async request=>{
    csrf(request);limit(request);const actor=await platformUser(request);
    await withTransaction(async client=>{
      await lockAccountLifecycle(client);await assertPlatformActor(client,actor.id);
      const current=(await client.query<{password_hash:string}>('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE',[actor.id])).rows[0];
      if(!await verifyPassword(request.body.currentPassword,current.password_hash)) throw new HttpError(400,'INVALID_CURRENT_PASSWORD','当前密码不正确');
      const target=(await client.query<{id:string}>("SELECT id FROM users WHERE lower(email)=lower($1) AND lifecycle_status='active' FOR UPDATE",[request.body.email.trim()])).rows[0];
      if(!target||target.id===actor.id) throw new HttpError(400,'HANDOVER_TARGET_INVALID','请选择其他正常账号');
      await assertActiveAccount(client,target.id);
      const already=(await client.query('SELECT 1 FROM platform_administrators WHERE user_id=$1',[target.id])).rowCount;
      if(!already&&(await client.query("SELECT 1 FROM memberships WHERE user_id=$1 AND status<>'removed'",[target.id])).rowCount) throw new HttpError(409,'HANDOVER_TARGET_HAS_ENTERPRISE','接任平台职责的账号不能属于普通企业');
      await client.query('INSERT INTO platform_administrators(user_id) VALUES($1) ON CONFLICT DO NOTHING',[target.id]);
      await client.query('DELETE FROM platform_administrators WHERE user_id=$1',[actor.id]);
      await client.query("UPDATE memberships SET role='brand_operator' WHERE user_id=$1 AND role='platform_admin'",[actor.id]);
      await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=ANY($1::uuid[])',[ [actor.id,target.id] ]);
      await audit(client,null,actor.id,'platform.role.handover','user',target.id,request.requestId);
    });return ok(request,{handedOver:true});
  });
  app.post<{Params:{id:string};Body:{resolution:string}}>('/api/v1/platform/account-governance/:id/resolve',{schema:{params:body({id:uuidSchema},['id']),body:body({resolution:{type:'string',minLength:1,maxLength:500}},['resolution'])}},async request=>{
    csrf(request);const actor=await platformUser(request);
    await withTransaction(async client=>{
      await lockAccountLifecycle(client);await assertPlatformActor(client,actor.id);
      const item=(await client.query<{user_id:string;workspace_id:string|null;kind:string}>('SELECT * FROM account_governance_cases WHERE id=$1 FOR UPDATE',[request.params.id])).rows[0];
      if(!item) throw new HttpError(404,'CASE_NOT_FOUND','记录不存在');
      if(item.kind==='enterprise_takeover' && item.workspace_id && !(await client.query(
        `SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN user_access_policies p ON p.user_id=u.id
          WHERE m.workspace_id=$1 AND m.role='tenant_admin' AND m.status='active' AND u.lifecycle_status='active'
          AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`,[item.workspace_id])).rowCount) throw new HttpError(409,'TAKEOVER_INCOMPLETE','请先任命有效企业管理员，再完成接管');
      await client.query("UPDATE account_governance_cases SET status='resolved',resolution=$2,resolved_by=$3,resolved_at=now() WHERE id=$1",[request.params.id,request.body.resolution.trim(),actor.id]);
      await audit(client,item.workspace_id,actor.id,'account.governance.resolved','user',item.user_id,request.requestId);
    });return ok(request,{resolved:true});
  });
  app.post<{Params:{id:string};Body:{revision:number}}>('/api/v1/platform/account-lifecycle-jobs/:id/retry',{schema:{params:body({id:uuidSchema},['id']),body:body({revision:{type:'integer',minimum:0}},['revision'])}},async request=>{
    csrf(request);const actor=await platformUser(request);
    await withTransaction(async client=>{
      await lockAccountLifecycle(client);await assertPlatformActor(client,actor.id);
      const current=(await client.query<{kind:string;notification_state:string;revision:number;expired:boolean}>("SELECT kind,notification_state,revision,(created_at<now()-interval '7 days' OR NOT (payload ? 'recipient')) AS expired FROM account_lifecycle_jobs WHERE id=$1 FOR UPDATE",[request.params.id])).rows[0];
      if(current?.kind==='notification'&&['unknown','submitting'].includes(current.notification_state))throw new HttpError(409,'ACCOUNT_NOTIFICATION_UNCERTAIN','通知提交结果未确认，请先查询邮件服务记录并登记核验结果');
      if(current?.kind==='notification'&&current.expired)throw new HttpError(410,'ACCOUNT_NOTIFICATION_EXPIRED','通知收件信息已过保留期，请通过受控人工渠道核验，不可重新发送');
      const job=await client.query("UPDATE account_lifecycle_jobs SET status='pending',attempts=0,available_at=now(),last_error=NULL,revision=revision+1 WHERE id=$1 AND status='failed' AND revision=$2 RETURNING user_id",[request.params.id,request.body.revision]);
      if(!job.rowCount) throw new HttpError(409,'JOB_NOT_RETRYABLE','该后台任务无需重试');
      await audit(client,null,actor.id,'account.lifecycle_job.retry','user',job.rows[0].user_id,request.requestId);
    });return ok(request,{retried:true});
  });
  const evidence={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_/-]{2,79}$'};
  const revision={type:'integer',minimum:0};
  app.post<{Params:{id:string};Body:{revision:number;outcome:string;evidenceRef:string}}>('/api/v1/platform/account-cleanup-reviews/:id/resolve',{
    schema:{params:body({id:uuidSchema},['id']),body:body({revision,outcome:{type:'string',enum:['cleaned','retained','no_records']},evidenceRef:evidence},['revision','outcome','evidenceRef'])},
  },async request=>{
    csrf(request);const actor=await platformUser(request);
    await withTransaction(async client=>{
      await lockAccountLifecycle(client);await assertPlatformActor(client,actor.id);
      const updated=await client.query("UPDATE account_cleanup_reviews SET status='resolved',outcome=$3,evidence_ref=$4,resolved_by=$5,resolved_at=now(),revision=revision+1 WHERE id=$1 AND revision=$2 AND status='pending' RETURNING user_id",[request.params.id,request.body.revision,request.body.outcome,request.body.evidenceRef,actor.id]);
      if(!updated.rowCount)throw new HttpError(409,'REVIEW_STATE_CHANGED','核验记录已更新，请刷新后查看');
      await audit(client,null,actor.id,'account.cleanup_review.resolved','user',updated.rows[0].user_id,request.requestId);
    });return ok(request,{resolved:true});
  });
  app.post<{Params:{id:string};Body:{revision:number;decision:string;evidenceRef:string}}>('/api/v1/platform/account-lifecycle-jobs/:id/reconcile',{
    schema:{params:body({id:uuidSchema},['id']),body:body({revision,decision:{type:'string',enum:['submitted','not_submitted']},evidenceRef:evidence},['revision','decision','evidenceRef'])},
  },async request=>{
    csrf(request);const actor=await platformUser(request);
    await withTransaction(async client=>{
      await lockAccountLifecycle(client);await assertPlatformActor(client,actor.id);
      const job=(await client.query<{user_id:string;revision:number;notification_state:string;can_resend:boolean}>("SELECT user_id,revision,notification_state,(created_at>=now()-interval '7 days' AND payload ? 'recipient') AS can_resend FROM account_lifecycle_jobs WHERE id=$1 AND kind='notification' FOR UPDATE",[request.params.id])).rows[0];
      if(!job||job.revision!==request.body.revision||job.notification_state!=='unknown')throw new HttpError(409,'NOTIFICATION_STATE_CHANGED','请刷新通知状态，只有结果待核验的通知可登记结果');
      const submitted=request.body.decision==='submitted';
      const state=submitted?'submitted':job.can_resend?'failed':'expired';
      await client.query(
        `UPDATE account_lifecycle_jobs SET notification_state=$2,status=CASE WHEN $2='submitted' THEN 'done' ELSE 'failed' END,
          completed_at=CASE WHEN $2='submitted' THEN now() ELSE NULL END,payload=CASE WHEN $2='submitted' THEN '{}'::jsonb ELSE payload END,
          attempts=5,last_error=CASE WHEN $2='submitted' THEN NULL WHEN $2='expired' THEN 'ACCOUNT_NOTIFICATION_EXPIRED' ELSE 'ACCOUNT_NOTIFICATION_NOT_SUBMITTED' END,
          revision=revision+1 WHERE id=$1`,[request.params.id,state]);
      await client.query(
        "INSERT INTO audit_logs(actor_user_id,action,resource_type,resource_id,request_id,result,details) VALUES($1,'account.notification.reconciled','user',$2,$3,'success',$4)",
        [actor.id,job.user_id,request.requestId,JSON.stringify({jobId:request.params.id,decision:request.body.decision,evidenceRef:request.body.evidenceRef})]);
    });return ok(request,{reconciled:true});
  });
}
