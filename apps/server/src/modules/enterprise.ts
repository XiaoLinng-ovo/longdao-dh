import { createHash, randomBytes } from 'node:crypto';
import { encryptSecret, decryptSecret } from './settings/secrets.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { audit, HttpError, platformUser, tenantAdmin, workspaceUser, uuidSchema, idParams } from '../infrastructure/http.js';
import { createSession, getSessionUser, hasSessionCookie, readCsrfCookie, issueCsrfToken } from '../infrastructure/session.js';
import { hashPassword, verifyPassword } from '../infrastructure/password.js';
import { enterpriseAiView as aiView, registerEnterpriseAiRoutes } from './enterprise-ai.js';
import { ENTERPRISE_AI_ORIGIN, enterpriseCapabilities } from '../infrastructure/ai-providers/enterprise-config.js';
import { probeOpenAiModels } from './ai-models.js';
import { ok } from '../types.js';
import { assertEnterpriseAdmin, registerEnterpriseSelfServiceRoutes } from './enterprise-self-service.js';
import { issueRegistrationEmailCode, RegistrationEmailDeliveryError, verifyRegistrationEmailCode } from './auth/email-verification.js';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const emailSchema={type:'string',format:'email',maxLength:254};
const objectBody=(properties:Record<string,unknown>,required:string[]=[])=>({type:'object',additionalProperties:false,properties,required});
const text={type:'string',minLength:1,maxLength:160,pattern:'.*\\S.*'};

const codeSchema={type:'string',minLength:32,maxLength:100,pattern:'^[A-Za-z0-9_-]+$'};
function invitationWebOrigin() {
  const configured=process.env.ENTERPRISE_INVITE_WEB_ORIGIN?.trim();
  if(!configured) return null;
  try {
    const url=new URL(configured);
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash) throw new Error();
    return url.origin;
  } catch { throw new HttpError(503,'INVITE_ORIGIN_INVALID','企业邀请地址配置无效，请联系平台管理员'); }
}
type InvitationDetails={id:string;workspaceId:string;enterpriseName:string;email:string|null;acceptedBy:string|null;role:string;expiresAt:Date;usedAt:Date|null;revokedAt:Date|null;organizationStatus:string};
const invitationSelect=`SELECT i.id,i.workspace_id AS "workspaceId",o.name AS "enterpriseName",i.email,i.accepted_by AS "acceptedBy",i.role,
  i.expires_at AS "expiresAt",i.used_at AS "usedAt",i.revoked_at AS "revokedAt",o.status AS "organizationStatus"
  FROM enterprise_invitations i JOIN workspaces w ON w.id=i.workspace_id JOIN organizations o ON o.id=w.organization_id`;
function invitationStatus(invitation:InvitationDetails) {
  return invitation.usedAt?'accepted':invitation.revokedAt?'revoked':new Date(invitation.expiresAt).getTime()<=Date.now()?'expired':invitation.organizationStatus!=='active'?'suspended':'pending';
}

async function platformAudit(client:PoolClient,request:FastifyRequest,userId:string,action:string,id:string|null) {
  await client.query(`INSERT INTO audit_logs(actor_user_id,action,resource_type,resource_id,request_id,result)
    VALUES($1,$2,'enterprise',$3,$4,'success')`,[userId,action,id,request.requestId]);
}
async function lockEnterprise(client:PoolClient,workspaceId:string) {
  const row=(await client.query<{id:string}>(`SELECT o.id FROM organizations o JOIN workspaces w ON w.organization_id=o.id
    WHERE w.id=$1 FOR UPDATE OF o`,[workspaceId])).rows[0];
  if(!row) throw new HttpError(404,'ENTERPRISE_NOT_FOUND');
  return row.id;
}
async function invite(client:PoolClient,workspaceId:string,email:string|undefined,role:string,actor:string,replaceId?:string) {
  const webOrigin=invitationWebOrigin();
  await lockEnterprise(client,workspaceId);
  const normalized=email?.trim().toLowerCase()||null;
  if(replaceId) {
    const replaced=await client.query(`UPDATE enterprise_invitations SET revoked_at=now() WHERE id=$1 AND workspace_id=$2 AND used_at IS NULL RETURNING id`,[replaceId,workspaceId]);
    if(!replaced.rowCount) throw new HttpError(404,'INVITATION_NOT_FOUND');
  }
  await client.query(`UPDATE enterprise_invitations SET revoked_at=now() WHERE workspace_id=$1 AND lower(email)=$2 AND used_at IS NULL`,[workspaceId,normalized]);
  const code=randomBytes(32).toString('base64url');
  const row=(await client.query(`INSERT INTO enterprise_invitations(workspace_id,email,role,token_hash,created_by,token_secret)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id,expires_at AS "expiresAt"`,[workspaceId,normalized,role,hash(code),actor,JSON.stringify(encryptSecret(code))])).rows[0];
  return {...row,code,email:normalized,role,webOrigin};
}

export async function registerEnterpriseRoutes(app:FastifyInstance) {
  registerEnterpriseSelfServiceRoutes(app);
  // Bound memory and key by the socket-derived IP, never an untrusted forwarded header.
  const attempts=new Map<string,{count:number;until:number}>();
  function invitationRateLimit(request:FastifyRequest,kind:'preview'|'accept') {
    const now=Date.now(),key=kind+':'+request.ip;
    for(const [entry,value] of attempts) if(value.until<=now) attempts.delete(entry);
    const current=attempts.get(key)??{count:0,until:now+60000};
    if(current.count>=(kind==='preview'?60:20)||(!attempts.has(key)&&attempts.size>=10000)) throw new HttpError(429,'INVITATION_RATE_LIMITED','操作过于频繁，请稍后重试');
    current.count++;attempts.set(key,current);
  }
  app.get('/api/v1/platform/accounts',async request=>{
    await platformUser(request);
    return ok(request,{items:(await query(`SELECT u.id,u.email,u.display_name AS "displayName",COALESCE(p.status,'active') AS status,
      EXISTS(SELECT 1 FROM platform_administrators pa WHERE pa.user_id=u.id) AS "isPlatformAdmin",
      (SELECT o.name FROM memberships m JOIN workspaces w ON w.id=m.workspace_id JOIN organizations o ON o.id=w.organization_id
       WHERE m.user_id=u.id AND m.status<>'removed' ORDER BY m.created_at LIMIT 1) AS "enterpriseName"
      FROM users u LEFT JOIN user_access_policies p ON p.user_id=u.id ORDER BY u.created_at DESC LIMIT 1000`))?.rows??[]});
  });
  app.patch<{Params:{id:string};Body:{status:'active'|'suspended'}}>('/api/v1/platform/accounts/:id',{
    schema:{params:idParams,body:objectBody({status:{enum:['active','suspended']}},['status'])}},async request=>{
    const user=await platformUser(request);
    if(user.id===request.params.id) throw new HttpError(409,'CANNOT_EDIT_SELF');
    await withTransaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(86718672)');
      if(!(await client.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE',[request.params.id])).rowCount) throw new HttpError(404,'ACCOUNT_NOT_FOUND');
      if(request.body.status==='suspended') await protectLastAdmin(client,request.params.id);
      await client.query(`INSERT INTO user_access_policies(user_id,status) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET status=$2,updated_at=now()`,[request.params.id,request.body.status]);
      if(request.body.status==='suspended') await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1',[request.params.id]);
      await platformAudit(client,request,user.id,'enterprise.account.status',request.params.id);
    });return ok(request,{updated:true});
  });
  app.get('/api/v1/platform/enterprises',async request=>{
    await platformUser(request);
    return ok(request,{items:(await query(`SELECT o.id,o.name,o.status,
      w.id AS "workspaceId",count(m.id) FILTER(WHERE m.status='active')::int AS "memberCount"
      FROM organizations o LEFT JOIN LATERAL(SELECT id FROM workspaces WHERE organization_id=o.id ORDER BY created_at,id LIMIT 1) w ON true
      LEFT JOIN memberships m ON m.workspace_id=w.id GROUP BY o.id,w.id ORDER BY o.created_at DESC LIMIT 1000`))?.rows??[]});
  });
  app.post<{Body:{name:string;adminEmail:string}}>('/api/v1/platform/enterprises',{schema:{body:objectBody({name:text,adminEmail:emailSchema},['name','adminEmail'])}},async(request,reply)=>{
    const user=await platformUser(request);
    const data=await withTransaction(async client=>{
      const organization=(await client.query<{id:string}>('INSERT INTO organizations(name) VALUES($1) RETURNING id',[request.body.name.trim()])).rows[0];
      const workspace=(await client.query<{id:string}>('INSERT INTO workspaces(organization_id,name) VALUES($1,$2) RETURNING id',[organization.id,request.body.name.trim()])).rows[0];
      const invitation=await invite(client,workspace.id,request.body.adminEmail,'tenant_admin',user.id);
      await platformAudit(client,request,user.id,'enterprise.create',organization.id);
      return {id:organization.id,workspaceId:workspace.id,invitation};
    });
    reply.code(201);return ok(request,data);
  });
  app.patch<{Params:{id:string};Body:{status?:string;name?:string}}>('/api/v1/platform/enterprises/:id',{
    schema:{params:idParams,body:objectBody({status:{enum:['active','suspended']},name:text})}},async request=>{
    const user=await platformUser(request);
    return ok(request,await withTransaction(async client=>{
      const updated=await client.query(`UPDATE organizations SET name=COALESCE($2,name),status=COALESCE($3,status),updated_at=now() WHERE id=$1 RETURNING id,status`,
      [request.params.id,request.body.name?.trim()??null,request.body.status??null]);
      if(!updated.rowCount) throw new HttpError(404,'ENTERPRISE_NOT_FOUND');
      await platformAudit(client,request,user.id,'enterprise.update',request.params.id);
      return updated.rows[0];
    }));
  });
  app.post<{Body:{workspaceId:string}}>('/api/v1/platform/context',{schema:{body:objectBody({workspaceId:uuidSchema},['workspaceId'])}},async request=>{
    await platformUser(request);
    throw new HttpError(410,'PLATFORM_CONTEXT_RETIRED','平台管理权限不授予企业工作空间访问权');
  });

  app.get('/api/v1/enterprise',async request=>{
    const user=await workspaceUser(request);
    const billing=(await query<{ownerUserId:string}>('SELECT owner_user_id AS "ownerUserId" FROM billing_accounts WHERE organization_id=$1',[user.organizationId]))?.rows[0];
    return ok(request,{id:user.organizationId,name:user.organizationName,workspaceId:user.workspaceId,role:user.role,
      isBillingOwner:billing?.ownerUserId===user.id,
      aiOrigin:ENTERPRISE_AI_ORIGIN,billingMode:'byok',aiStatus:await aiView(user.workspaceId,false)});
  });
  app.get('/api/v1/enterprise/usage',async request=>{
    const user=await tenantAdmin(request);
    const usage=(await query(`SELECT operation,status,sum(units)::int AS units,count(*)::int AS jobs FROM enterprise_speech_jobs
      WHERE organization_id=$1 AND period=date_trunc('month',now())::date GROUP BY operation,status`,[user.organizationId]))?.rows??[];
    const policy=(await query('SELECT enabled,asr_seconds AS "asrSeconds",ocr_seconds AS "ocrSeconds",tts_characters AS "ttsCharacters" FROM enterprise_speech_policies WHERE organization_id=$1',[user.organizationId]))?.rows[0]
      ??{enabled:true,asrSeconds:1800,ocrSeconds:1800,ttsCharacters:10000};
    const tasks=(await query(`SELECT created_by AS "userId",task_type AS "taskType",status,count(*)::int AS count FROM generation_tasks
      WHERE workspace_id=$1 AND created_at>=date_trunc('month',now()) GROUP BY created_by,task_type,status`,[user.workspaceId]))?.rows??[];
    const audits=(await query(`SELECT id,actor_user_id AS "actorId",action,resource_type AS resource,created_at AS "createdAt" FROM audit_logs
      WHERE workspace_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,[user.workspaceId]))?.rows??[];
    return ok(request,{policy,speech:usage,tasks,audits});
  });
  app.get<{Params:{id:string}}>('/api/v1/platform/enterprises/:id/speech',{schema:{params:idParams}},async request=>{
    await platformUser(request);
    if(!(await query('SELECT 1 FROM organizations WHERE id=$1',[request.params.id]))?.rowCount) throw new HttpError(404,'ENTERPRISE_NOT_FOUND');
    const policy=(await query(`SELECT enabled,asr_seconds AS "asrSeconds",ocr_seconds AS "ocrSeconds",tts_characters AS "ttsCharacters"
      FROM enterprise_speech_policies WHERE organization_id=$1`,[request.params.id]))?.rows[0]??{enabled:true,asrSeconds:1800,ocrSeconds:1800,ttsCharacters:10000};
    return ok(request,{policy});
  });
  app.put<{Params:{id:string};Body:{enabled:boolean;asrSeconds:number;ocrSeconds:number;ttsCharacters:number}}>('/api/v1/platform/enterprises/:id/speech',{
    schema:{params:idParams,body:objectBody({enabled:{type:'boolean'},asrSeconds:{type:'integer',minimum:0,maximum:10000000},ocrSeconds:{type:'integer',minimum:0,maximum:10000000},ttsCharacters:{type:'integer',minimum:0,maximum:100000000}},['enabled','asrSeconds','ocrSeconds','ttsCharacters'])}},async request=>{
    const user=await platformUser(request),body=request.body;
    await withTransaction(async client=>{
      if(!(await client.query('SELECT 1 FROM organizations WHERE id=$1 FOR UPDATE',[request.params.id])).rowCount) throw new HttpError(404,'ENTERPRISE_NOT_FOUND');
      await client.query(`INSERT INTO enterprise_speech_policies(organization_id,enabled,asr_seconds,ocr_seconds,tts_characters) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(organization_id) DO UPDATE SET enabled=$2,asr_seconds=$3,ocr_seconds=$4,tts_characters=$5`,[request.params.id,body.enabled,body.asrSeconds,body.ocrSeconds,body.ttsCharacters]);
      await platformAudit(client,request,user.id,'enterprise.speech_policy.update',request.params.id);
    });return ok(request,{saved:true});
  });
  app.get('/api/v1/enterprise/members',async(request,reply)=>{
    const user=await tenantAdmin(request);
    reply.header('cache-control','no-store');
    return ok(request,{items:(await query(`SELECT m.id,m.user_id AS "userId",u.email,u.display_name AS "displayName",m.role,m.status,
      COALESCE(p.status,'active') AS "accountStatus",COALESCE(p.can_use_platform,true) AS "canUsePlatform" FROM memberships m JOIN users u ON u.id=m.user_id
      LEFT JOIN user_access_policies p ON p.user_id=u.id WHERE m.workspace_id=$1 ORDER BY m.created_at,m.id`,[user.workspaceId]))?.rows??[],
      invitations:(await query(`SELECT id,email,role,expires_at AS "expiresAt",used_at AS "usedAt",revoked_at AS "revokedAt",
        CASE WHEN used_at IS NULL AND revoked_at IS NULL AND expires_at>now() THEN token_secret END AS "tokenSecret"
        FROM enterprise_invitations WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100`,[user.workspaceId]))?.rows.map(({tokenSecret,...invitation})=>{
        let code:string|undefined;
        if(tokenSecret) { try {code=decryptSecret(tokenSecret);} catch { /* A rotated key requires a replacement invitation. */ } }
        return {...invitation,...(code?{code,webOrigin:invitationWebOrigin()}: {})};
      })??[]});
  });
  app.post<{Body:{email?:string;replaceInvitationId?:string;role?:'tenant_admin'|'brand_operator'}}>('/api/v1/enterprise/invitations',{
    schema:{body:objectBody({email:emailSchema,replaceInvitationId:uuidSchema,role:{enum:['tenant_admin','brand_operator']}})}},async request=>{
    const user=await tenantAdmin(request),role=request.body.role??'brand_operator';
    return ok(request,await withTransaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(86718672)');
      await lockEnterprise(client,user.workspaceId);
      await assertEnterpriseAdmin(client,user.id,user.workspaceId);
      const invitation=await invite(client,user.workspaceId,request.body.email,role,user.id,request.body.replaceInvitationId);
      await audit(client,user.workspaceId,user.id,'enterprise.invite','invitation',invitation.id,request.requestId);
      return invitation;
    }));
  });
  app.delete<{Params:{id:string}}>('/api/v1/enterprise/invitations/:id',{schema:{params:idParams}},async request=>{
    const user=await tenantAdmin(request);
    return ok(request,await withTransaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(86718672)');
      await lockEnterprise(client,user.workspaceId);
      await assertEnterpriseAdmin(client,user.id,user.workspaceId);
      const row=await client.query(`UPDATE enterprise_invitations SET revoked_at=now() WHERE id=$1 AND workspace_id=$2 AND used_at IS NULL
        RETURNING id`,[request.params.id,user.workspaceId]);
      if(!row.rowCount) throw new HttpError(404,'INVITATION_NOT_FOUND');
      await audit(client,user.workspaceId,user.id,'enterprise.invite.revoke','invitation',request.params.id,request.requestId);
      return {revoked:true};
    }));
  });
  app.patch<{Params:{id:string};Body:{status?:'active'|'disabled'|'removed';role?:'tenant_admin'|'brand_operator'}}>('/api/v1/enterprise/members/:id',{
    schema:{params:idParams,body:objectBody({status:{enum:['active','disabled','removed']},role:{enum:['tenant_admin','brand_operator']}})}},async request=>{
    const user=await tenantAdmin(request);
    return ok(request,await withTransaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(86718672)');
      await lockEnterprise(client,user.workspaceId);
      await assertEnterpriseAdmin(client,user.id,user.workspaceId);
      const target=(await client.query<{userId:string;role:string;status:string}>(`SELECT user_id AS "userId",role,status FROM memberships
        WHERE id=$1 AND workspace_id=$2 FOR UPDATE`,[request.params.id,user.workspaceId])).rows[0];
      if(!target) throw new HttpError(404,'MEMBER_NOT_FOUND');
      if(target.userId===user.id) throw new HttpError(409,'CANNOT_EDIT_SELF');
      if(target.role==='platform_admin') throw new HttpError(403,'PLATFORM_IDENTITY_PROTECTED');
      if(request.body.role==='tenant_admin'&&(await client.query(`SELECT 1 FROM user_access_policies WHERE user_id=$1 AND (status<>'active' OR NOT can_use_platform)
        UNION ALL SELECT 1 FROM platform_administrators WHERE user_id=$1`,[target.userId])).rowCount) throw new HttpError(403,'ACCOUNT_UNAVAILABLE','无法授权已停用或平台管理员账号');
      if(request.body.status==='active'&&(await client.query(`SELECT 1 FROM memberships WHERE user_id=$1 AND workspace_id<>$2 AND status<>'removed'`,[target.userId,user.workspaceId])).rowCount) throw new HttpError(409,'ACCOUNT_ALREADY_IN_ENTERPRISE');
      if(target.role==='tenant_admin'&&target.status==='active'&&(request.body.status&&request.body.status!=='active'||request.body.role==='brand_operator')) {
        const other=await client.query(`SELECT 1 FROM memberships m LEFT JOIN user_access_policies p ON p.user_id=m.user_id
          WHERE m.workspace_id=$1 AND m.id<>$2 AND m.role='tenant_admin' AND m.status='active'
          AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`,[user.workspaceId,request.params.id]);
        if(!other.rowCount) throw new HttpError(409,'LAST_ENTERPRISE_ADMIN','必须保留至少一名有效企业管理员');
      }
      if((request.body.status&&request.body.status!=='active'||request.body.role==='brand_operator')&&
        (await client.query('SELECT 1 FROM billing_accounts WHERE organization_id=$1 AND owner_user_id=$2',[user.organizationId,target.userId])).rowCount) {
        throw new HttpError(409,'BILLING_OWNER_HANDOVER_REQUIRED','请先由订阅负责人完成企业管理交接');
      }
      await client.query('UPDATE memberships SET status=COALESCE($3,status),role=COALESCE($4,role) WHERE id=$1 AND workspace_id=$2',
        [request.params.id,user.workspaceId,request.body.status??null,request.body.role??null]);
      if(request.body.status&&request.body.status!=='active') await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND workspace_id=$2',[target.userId,user.workspaceId]);
      if(request.body.role!==undefined||request.body.status&&request.body.status!=='active') {
        await client.query(`UPDATE enterprise_invitations SET revoked_at=now() WHERE workspace_id=$1
          AND lower(email)=(SELECT lower(email) FROM users WHERE id=$2) AND used_at IS NULL`,[user.workspaceId,target.userId]);
      }
      await audit(client,user.workspaceId,user.id,'enterprise.member.update','membership',request.params.id,request.requestId);
      return {updated:true};
    }));
  });

  app.post<{Body:{code:string}}>('/api/auth/enterprise/preview',{
    schema:{body:objectBody({code:codeSchema},['code'])},
    preValidation:async request=>invitationRateLimit(request,'preview'),
  },async request=>{
    const invitation=(await query<InvitationDetails>(invitationSelect+' WHERE i.token_hash=$1',[hash(request.body.code)]))?.rows[0];
    if(!invitation) throw new HttpError(404,'INVITATION_INVALID','邀请码无效，请向企业管理员索取新邀请');
    const status=invitationStatus(invitation),session=await getSessionUser(request);
    const account=(await query<{hasPassword:boolean;accountConflict:boolean;platformAccount:boolean}>(
      `SELECT u.password_hash IS NOT NULL AS "hasPassword",
        EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.workspace_id<>$2 AND m.status<>'removed') AS "accountConflict",
        EXISTS(SELECT 1 FROM platform_administrators p WHERE p.user_id=u.id) AS "platformAccount"
      FROM users u WHERE lower(u.email)=$1`,[invitation.email?.toLowerCase()??session?.email.toLowerCase()??null,invitation.workspaceId]))?.rows[0];
    const sessionMatches=Boolean(session&&(!invitation.email||session.email.toLowerCase()===invitation.email.toLowerCase()));
    const alreadyMember=Boolean(sessionMatches&&session?.workspaceId===invitation.workspaceId);
    return ok(request,{enterpriseName:invitation.enterpriseName,email:invitation.email,role:invitation.role,expiresAt:invitation.expiresAt,status,
      accountMode:!invitation.email?'authenticated':account?.hasPassword?'existing':'new',sessionEmail:session?.email??null,sessionMatches,alreadyMember,
      accountConflict:Boolean(account?.accountConflict),platformAccount:Boolean(account?.platformAccount)});
  });

  app.post<{Body:{code:string}}>('/api/auth/enterprise/email-code',{
    schema:{body:objectBody({code:codeSchema},['code'])},
    preValidation:async request=>invitationRateLimit(request,'preview'),
  },async(request,reply)=>{
    const invitation=(await query<InvitationDetails>(invitationSelect+' WHERE i.token_hash=$1',[hash(request.body.code)]))?.rows[0];
    if(!invitation||invitationStatus(invitation)!=='pending') throw new HttpError(400,'INVITATION_INVALID','邀请无效或已过期，请索取新邀请');
    try {
      if(!invitation.email) throw new HttpError(401,'INVITATION_LOGIN_REQUIRED','请先登录账号，再接受此邀请');
      const result=await issueRegistrationEmailCode(invitation.email,request.ip,'',true);
      if(result.kind==='already_registered') throw new HttpError(409,'EMAIL_ALREADY_EXISTS','该邮箱已注册，请使用原登录密码加入企业');
      if(result.kind==='rate_limited') {
        reply.header('retry-after',String(result.retryAfterSeconds));
        throw new HttpError(429,'EMAIL_CODE_RATE_LIMITED',`请在 ${result.retryAfterSeconds} 秒后重试`);
      }
      if(result.kind!=='sent') throw new HttpError(503,'EMAIL_SERVICE_NOT_CONFIGURED','邮箱验证码服务尚未配置，请联系平台管理员');
      return ok(request,result);
    } catch(error) {
      if(error instanceof RegistrationEmailDeliveryError) throw new HttpError(502,'EMAIL_DELIVERY_FAILED','验证码发送失败，请稍后重试');
      throw error;
    }
  });

  app.post<{Body:{code:string;email?:string;password?:string;displayName?:string;verificationCode?:string;confirmTransfer?:boolean}}>('/api/auth/enterprise/accept',{
    schema:{body:objectBody({code:codeSchema,email:emailSchema,password:{type:'string',minLength:1,maxLength:1024},displayName:text,verificationCode:{type:'string',pattern:'^[0-9]{6}$'},confirmTransfer:{type:'boolean'}},['code'])},
    preValidation:async request=>invitationRateLimit(request,'accept'),
  },async(request,reply)=>{
    const sessionUser=await getSessionUser(request);
    if(sessionUser&&hasSessionCookie(request)&&(!readCsrfCookie(request)||request.headers['x-csrf-token']!==readCsrfCookie(request))) throw new HttpError(403,'CSRF_TOKEN_INVALID','安全验证已失效，请刷新页面后重试');
    const result=await withTransaction(async client=>{
      // Match administrative lock order: identity, global account policy, enterprise, invitation.
      const candidate=(await client.query<InvitationDetails>(invitationSelect+' WHERE i.token_hash=$1',[hash(request.body.code)])).rows[0];
      if(!candidate) throw new HttpError(400,'INVITATION_INVALID','邀请码无效，请联系企业管理员');
      if(!candidate.email&&!sessionUser) throw new HttpError(401,'INVITATION_LOGIN_REQUIRED','请先登录账号，再接受此邀请');
      const email=candidate.email?.toLowerCase()??sessionUser!.email.toLowerCase();
      if(request.body.email&&request.body.email.trim().toLowerCase()!==email) throw new HttpError(400,'INVITATION_INVALID','邀请邮箱不匹配');
      if(sessionUser&&sessionUser.email.toLowerCase()!==email) throw new HttpError(409,'INVITATION_ACCOUNT_MISMATCH','当前登录账号与邀请邮箱不一致，请先退出当前账号');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,8671))',[email]);
      await client.query('SELECT pg_advisory_xact_lock(86718672)');
      const targetOrganizationId=await lockEnterprise(client,candidate.workspaceId);
      const invitation=(await client.query<InvitationDetails>(invitationSelect+' WHERE i.id=$1 FOR UPDATE OF i',[candidate.id])).rows[0];
      let account=(await client.query<{id:string;passwordHash:string|null}>('SELECT id,password_hash AS "passwordHash" FROM users WHERE lower(email)=$1 FOR UPDATE',[email])).rows[0];
      if(account?.passwordHash&&sessionUser?.id!==account.id&&!await verifyPassword(request.body.password??'',account.passwordHash)) throw new HttpError(403,'EXISTING_PASSWORD_REQUIRED','该邮箱已有账号，请填写原登录密码');
      if(account&&(await client.query('SELECT 1 FROM platform_administrators WHERE user_id=$1 UNION ALL SELECT 1 FROM user_access_policies WHERE user_id=$1 AND (status<>\'active\' OR NOT can_use_platform)',[account.id])).rowCount) throw new HttpError(403,'ACCOUNT_UNAVAILABLE','此账号不可加入企业，请联系平台管理员');
      const status=invitationStatus(invitation);
      if(status!=='pending') {
        if(status==='accepted'&&account&&(invitation.email!==null||invitation.acceptedBy===account.id)&&(sessionUser?.id===account.id||Boolean(account.passwordHash))&&invitation.organizationStatus==='active'&&(await client.query("SELECT 1 FROM memberships WHERE user_id=$1 AND workspace_id=$2 AND status='active'",[account.id,invitation.workspaceId])).rowCount) return {userId:account.id,workspaceId:invitation.workspaceId};
        throw new HttpError(400,'INVITATION_INVALID',({expired:'邀请已过期，请联系管理员重新邀请',revoked:'邀请已撤销，请索取新的邀请码',accepted:'邀请已使用，请直接登录',suspended:'企业已停用，请联系管理员'} as Record<string,string>)[status]);
      }
      if(!candidate.email&&(!account||account.id!==sessionUser?.id)) throw new HttpError(401,'INVITATION_LOGIN_REQUIRED','请重新登录后接受邀请');
      if(candidate.email&&!account?.passwordHash&&(request.body.password?.length??0)<12) throw new HttpError(400,'PASSWORD_TOO_SHORT','新账号密码至少需要 12 位');
      if(candidate.email&&!account?.passwordHash) {
        const verification=await verifyRegistrationEmailCode(client,email,request.body.verificationCode??'');
        if(verification.kind!=='valid') return {verificationFailure:verification};
        if(verification.invitationId) throw new HttpError(400,'EMAIL_VERIFICATION_REQUIRED','请重新获取受邀邮箱验证码');
      }
      if(!account) account=(await client.query<{id:string;passwordHash:string|null}>(`INSERT INTO users(email,display_name,password_hash) VALUES($1,$2,$3) RETURNING id,password_hash AS "passwordHash"`,[email,request.body.displayName?.trim()||email.split('@')[0],await hashPassword(request.body.password!)])).rows[0];
      else if(candidate.email&&!account.passwordHash) await client.query('UPDATE users SET password_hash=$2,updated_at=now() WHERE id=$1',[account.id,await hashPassword(request.body.password!)]);
      const existing=(await client.query<{status:string}>("SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2",[account.id,invitation.workspaceId])).rows[0];
      if(existing?.status==='disabled') throw new HttpError(403,'MEMBERSHIP_DISABLED','成员已停用，请联系管理员恢复');
      const priorMemberships=(await client.query<{id:string;workspaceId:string;organizationId:string;role:string;status:string}>(
        `SELECT m.id,m.workspace_id AS "workspaceId",w.organization_id AS "organizationId",m.role,m.status
         FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
         WHERE m.user_id=$1 AND m.workspace_id<>$2 AND m.status<>'removed' ORDER BY m.workspace_id FOR UPDATE OF m`,
        [account.id,invitation.workspaceId])).rows;
      if(priorMemberships.length&&!request.body.confirmTransfer) throw new HttpError(409,'ENTERPRISE_TRANSFER_CONFIRMATION_REQUIRED','请确认退出原企业后再加入');
      const sourceOrganizations=new Map(priorMemberships.map(membership=>[membership.organizationId,membership.workspaceId]));
      const suspendOrganizations=new Map<string,string>();
      // Count the whole enterprise, including disabled members; serialize with invitations and handovers.
      for(const [organizationId,workspaceId] of sourceOrganizations) {
        await lockEnterprise(client,workspaceId);
        const isAdmin=priorMemberships.some(membership=>membership.organizationId===organizationId&&membership.role==='tenant_admin'&&membership.status==='active');
        if(organizationId!==targetOrganizationId&&isAdmin&&!(await client.query(`SELECT 1 FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
          WHERE w.organization_id=$1 AND m.user_id<>$2 AND m.status<>'removed' LIMIT 1`,[organizationId,account.id])).rowCount) {
          suspendOrganizations.set(organizationId,workspaceId);
        }
      }
      for(const membership of priorMemberships) {
        if(suspendOrganizations.has(membership.organizationId)||membership.role!=='tenant_admin'||membership.status!=='active') continue;
        if(!(await client.query(`SELECT 1 FROM memberships m LEFT JOIN user_access_policies p ON p.user_id=m.user_id
          WHERE m.workspace_id=$1 AND m.user_id<>$2 AND m.role='tenant_admin' AND m.status='active'
          AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`,[membership.workspaceId,account.id])).rowCount) {
          throw new HttpError(409,'LAST_ENTERPRISE_ADMIN','原企业仍有其他成员，请先转交企业管理员，再接受邀请');
        }
      }
      if(priorMemberships.length&&(await client.query(`SELECT 1 FROM billing_accounts b JOIN workspaces w ON w.organization_id=b.organization_id
        JOIN memberships m ON m.workspace_id=w.id WHERE b.owner_user_id=$1 AND m.user_id=$1 AND m.workspace_id<>$2 AND m.status<>'removed'
        AND NOT (b.organization_id=ANY($3::uuid[]))`,[account.id,invitation.workspaceId,[...suspendOrganizations.keys()]])).rowCount) {
        throw new HttpError(409,'BILLING_OWNER_HANDOVER_REQUIRED','请先交接原企业的管理及订阅负责人');
      }
      for(const [organizationId,workspaceId] of suspendOrganizations) {
        await client.query("UPDATE organizations SET status='suspended',updated_at=now() WHERE id=$1",[organizationId]);
        await client.query(`UPDATE enterprise_invitations SET revoked_at=now() WHERE used_at IS NULL AND revoked_at IS NULL
          AND workspace_id IN (SELECT id FROM workspaces WHERE organization_id=$1)`,[organizationId]);
        await client.query(`UPDATE sessions SET revoked_at=now() WHERE revoked_at IS NULL
          AND workspace_id IN (SELECT id FROM workspaces WHERE organization_id=$1)`,[organizationId]);
        await audit(client,workspaceId,account.id,'enterprise.invitation.suspend_empty','enterprise',organizationId,request.requestId);
      }
      for(const membership of priorMemberships) {
        await client.query("UPDATE memberships SET status='removed' WHERE id=$1",[membership.id]);
        await audit(client,membership.workspaceId,account.id,'enterprise.invitation.transfer_out','membership',membership.id,request.requestId);
      }
      if(priorMemberships.length) await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[account.id]);
      await client.query(`INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3) ON CONFLICT(user_id,workspace_id)
        DO UPDATE SET status='active',role=CASE WHEN memberships.status='active' AND memberships.role='tenant_admin' THEN memberships.role ELSE EXCLUDED.role END`,[account.id,invitation.workspaceId,invitation.role]);
      await client.query('UPDATE enterprise_invitations SET used_at=now(),accepted_by=$2 WHERE id=$1',[invitation.id,account.id]);
      if(invitation.role==='tenant_admin') await client.query(`INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until)
        SELECT organization_id,$2,'trial',now() FROM workspaces WHERE id=$1 ON CONFLICT DO NOTHING`,[invitation.workspaceId,account.id]);
      await audit(client,invitation.workspaceId,account.id,'enterprise.invitation.accept','invitation',invitation.id,request.requestId);
      return {userId:account.id,workspaceId:invitation.workspaceId};
    });
    if(result.verificationFailure) {
      const verification=result.verificationFailure;
      throw new HttpError(verification.kind==='too_many_attempts'?429:400,'EMAIL_VERIFICATION_REQUIRED',
        verification.kind==='invalid'?`验证码不正确，还可尝试 ${verification.attemptsRemaining} 次`:'验证码无效或已过期，请重新获取受邀邮箱验证码');
    }
    const session=await createSession(result.userId,result.workspaceId),csrf=issueCsrfToken(),secure=process.env.NODE_ENV==='production'?'; Secure':'';
    reply.header('set-cookie',[`ld_session=${session.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`,`ld_csrf=${csrf}; SameSite=Lax; Path=/; Max-Age=604800${secure}`]);
    reply.header('x-csrf-token',csrf);
    return ok(request,{accepted:true,workspaceId:result.workspaceId});
  });

  await registerEnterpriseAiRoutes(app);
  app.post<{Body:{apiKey:string}}>('/api/v1/platform/model-catalog/models',{
    schema:{body:objectBody({apiKey:{type:'string',minLength:8,maxLength:4096}},['apiKey'])}},async request=>{
    await platformUser(request);
    const key=request.body.apiKey.trim();
    if(key.length<8||/\s/.test(key)) throw new HttpError(400,'AI_KEY_INVALID','API Key 不能包含空白字符且长度至少为 8');
    return ok(request,await detectEnterpriseModels(key));
  });
  app.get('/api/v1/platform/model-catalog',async request=>{await platformUser(request);return ok(request,{items:(await query('SELECT model,capabilities,enabled FROM enterprise_model_catalog ORDER BY model'))?.rows??[]});});
  app.get('/api/v1/platform/service-rates',async request=>{
    await platformUser(request);return ok(request,{items:[],billingMode:'subscription',platformTaskCharge:0});
  });
  app.put<{Body:{service:string;name:string;credits:number}}>('/api/v1/platform/service-rates',{
    schema:{body:objectBody({service:{enum:['frame-analysis','storyboard','video-original','video-remix']},name:text,credits:{type:'integer',minimum:1,maximum:1000000}},['service','name','credits'])}},async request=>{
    await platformUser(request);
    throw new HttpError(410,'TASK_RATES_RETIRED','企业自带 API Key 不收取平台任务费');
  });
  app.put<{Body:{model:string;capabilities:string[];enabled:boolean}}>('/api/v1/platform/model-catalog',{
    schema:{body:objectBody({model:{...text,maxLength:200},capabilities:{type:'array',items:{enum:[...enterpriseCapabilities]},minItems:1,uniqueItems:true},enabled:{type:'boolean'}},['model','capabilities','enabled'])}},async request=>{
    const user=await platformUser(request);
    await withTransaction(async client=>{
      await client.query(`INSERT INTO enterprise_model_catalog(model,capabilities,enabled) VALUES($1,$2,$3)
        ON CONFLICT(model) DO UPDATE SET capabilities=$2,enabled=$3,updated_at=now()`,[request.body.model.trim(),request.body.capabilities,request.body.enabled]);
      await platformAudit(client,request,user.id,'enterprise.model_catalog.update',null);
    });return ok(request,{saved:true});
  });
}

async function detectEnterpriseModels(apiKey:string) {
  const result=await probeOpenAiModels(ENTERPRISE_AI_ORIGIN,apiKey);
  const catalog=(await query<{model:string;capabilities:string[];enabled:boolean}>('SELECT model,capabilities,enabled FROM enterprise_model_catalog ORDER BY model'))?.rows??[];
  const models=[...new Set(result.models.map(model=>model.id).filter(id=>id.length<=200))].sort();
  const ids=new Set(models),registered=new Set(catalog.map(model=>model.model));
  return {durationMs:result.durationMs,total:models.length,
    items:catalog.filter(model=>model.enabled&&ids.has(model.model)),
    unreviewed:models.filter(model=>!registered.has(model)),
    disabled:catalog.filter(model=>!model.enabled&&ids.has(model.model)).map(model=>model.model)};
}



export async function protectLastAdmin(client:PoolClient,userId:string) {
  const scopes=await client.query<{workspaceId:string}>(`SELECT workspace_id AS "workspaceId" FROM memberships WHERE user_id=$1 AND role='tenant_admin' AND status='active' ORDER BY workspace_id`,[userId]);
  for(const scope of scopes.rows) {
    await lockEnterprise(client,scope.workspaceId);
    if(!(await client.query(`SELECT 1 FROM memberships m LEFT JOIN user_access_policies p ON p.user_id=m.user_id
      WHERE m.workspace_id=$1 AND m.user_id<>$2 AND m.role='tenant_admin' AND m.status='active'
      AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`,[scope.workspaceId,userId])).rowCount) throw new HttpError(409,'LAST_ENTERPRISE_ADMIN','请先任命另一名有效企业管理员');
  }
  if((await client.query('SELECT 1 FROM platform_administrators WHERE user_id=$1',[userId])).rowCount &&
    !(await client.query(`SELECT 1 FROM platform_administrators a LEFT JOIN user_access_policies p ON p.user_id=a.user_id
      WHERE a.user_id<>$1 AND COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)`,[userId])).rowCount) throw new HttpError(409,'LAST_PLATFORM_ADMIN');
}
