import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, mock } from 'node:test';
import nodemailer from 'nodemailer';
import { buildApp } from '../apps/server/src/app.ts';
import { getPool, query } from '../apps/server/src/infrastructure/postgres.ts';
import { inspectAccountLifecycle } from '../scripts/account-lifecycle-release-check.mts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { hashPassword } from '../apps/server/src/infrastructure/password.ts';
import { hashAccountVerificationCode } from '../apps/server/src/modules/auth/email-verification.ts';
import { sweepAccountLifecycle } from '../apps/server/src/workers/account-lifecycle.ts';
import { sweepTimedOutGenerationTasks } from '../apps/server/src/modules/generation-timeout.ts';
import { recoverInterruptedGenerations } from '../apps/server/src/modules/generation-recovery.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

test('account lifecycle: leave, suspend, handover, close and durable cleanup',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),restoreSecret=useTestEmailVerificationSecret();
  const names=['ACCOUNT_CLOSURE_ENABLED','SMTP_HOST','SMTP_FROM','SMTP_USER','SMTP_PASS'];
  const previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));
  process.env.ACCOUNT_CLOSURE_ENABLED='true';process.env.SMTP_HOST='127.0.0.1';process.env.SMTP_FROM='fixture@example.test';delete process.env.SMTP_USER;delete process.env.SMTP_PASS;
  const mail:Array<any>=[];
  const transport=mock.method(nodemailer,'createTransport',()=>({sendMail:async(message:any)=>{mail.push(message);return{};}}) as any);
  const app=buildApp();app.log.level='silent';let ip=1;
  const password='Account-Lifecycle-Test-123';
  async function fixture(platform=false){
    const id=randomUUID(),email=id+'@lifecycle.test';
    await query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)',[id,email,'测试账号',await hashPassword(password)]);
    if(platform)await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[id]);
    return{id,email,token:(await createSession(id,null)).token};
  }
  async function call(path:string,method:any='GET',payload?:any,token='',expected=200){
    const response=await app.inject({method,url:path,...(payload===undefined?{}:{payload}),headers:token?{authorization:'Bearer '+token}:{},remoteAddress:'192.0.2.'+ip++});
    assert.equal(response.statusCode,expected,response.body);return response.json().data;
  }
  const lifecycle=async(id:string)=>(await query('SELECT lifecycle_status,email,phone,password_hash FROM users WHERE id=$1',[id]))!.rows[0];
  try{
    const admin=await fixture(true),otherAdmin=await fixture(true),ordinary=await fixture(),outsider=await fixture();
    await t.test('release preflight is read-only and verifies lifecycle guards in an isolated database',async()=>{
      const before=(await query('SELECT count(*)::int n FROM users'))!.rows[0].n;
      const report=await inspectAccountLifecycle(getPool()!);
      assert.equal(report.status,'database-check-passed');assert.deepEqual(report.blockers,[]);
      assert.equal((await query('SELECT count(*)::int n FROM users'))!.rows[0].n,before);
    });
    await t.test('cross-tenant governance checks role, reason, self protection and both endpoints',async()=>{
      const directory=await call('/api/v1/admin/users?page=1&pageSize=1&search='+ordinary.email,'GET',undefined,admin.token);
      assert.equal(directory.total,1);assert.equal(directory.items[0].id,ordinary.id);assert.equal(directory.pageSize,1);
      assert.ok(directory.summary.total>=4);
      const impact=await call('/api/v1/admin/users/'+ordinary.id+'/impact','GET',undefined,admin.token);assert.equal(impact.tasks.running,0);assert.deepEqual(impact.memberships,[]);
      await call('/api/v1/admin/users/'+ordinary.id+'/impact','GET',undefined,outsider.token,403);
      await call('/api/v1/admin/users?page=1&pageSize=101','GET',undefined,admin.token,400);
      await call('/api/v1/admin/users/'+ordinary.id,'PATCH',{status:'suspended',reason:'安全风险'},outsider.token,403);
      await call('/api/v1/admin/users/'+ordinary.id,'PATCH',{status:'suspended'},admin.token,400);
      await call('/api/v1/admin/users/'+admin.id,'PATCH',{status:'suspended',reason:'安全风险'},admin.token,400);
      const commandKey=randomUUID(),body={status:'suspended',reason:'安全风险',commandKey};
      await call('/api/v1/admin/users/'+ordinary.id,'PATCH',body,admin.token);
      await call('/api/v1/admin/users/'+ordinary.id,'PATCH',body,admin.token);
      await call('/api/v1/admin/users/'+ordinary.id,'PATCH',{...body,reason:'不同内容'},admin.token,409);
      await call('/api/auth/me','GET',undefined,ordinary.token,401);
      await assert.rejects(createSession(ordinary.id,null),{code:'ACCOUNT_UNAVAILABLE'});
      await call('/api/auth/login','POST',{email:ordinary.email,password},'',403);
      await call('/api/v1/platform/accounts/'+ordinary.id,'PATCH',{status:'active',reason:'解除限制'},admin.token);
      await call('/api/auth/me','GET',undefined,ordinary.token,401);
      ordinary.token=(await createSession(ordinary.id,null)).token;
      await call('/api/auth/me','GET',undefined,ordinary.token);
      assert.equal((await query("SELECT count(*)::int n FROM audit_logs WHERE action='admin.account.suspended' AND resource_id=$1",[ordinary.id]))!.rows[0].n,1);
      assert.equal((await query("SELECT details->>'reason' reason FROM audit_logs WHERE action='admin.account.suspended' AND resource_id=$1",[ordinary.id]))!.rows[0].reason,'安全风险');
    });
    const founder=await fixture(),member=await fixture();let workspace='',organization='';
    await t.test('last enterprise administrator supports explicit security takeover, normal leave stays protected',async()=>{
      const created=await call('/api/auth/enterprise/create','POST',{name:'生命周期企业'},founder.token);workspace=created.workspaceId;organization=created.organizationId;
      founder.token=(await createSession(founder.id,workspace)).token;
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[member.id,workspace]);member.token=(await createSession(member.id,workspace)).token;
      await call('/api/v1/enterprise/leave','POST',{},founder.token,409);
      await call('/api/v1/platform/accounts/'+founder.id,'PATCH',{status:'suspended',reason:'安全风险'},admin.token,409);
      await call('/api/v1/platform/accounts/'+founder.id,'PATCH',{status:'suspended',reason:'安全风险',confirmTakeover:true},admin.token);
      const cases=await call('/api/v1/platform/account-governance','GET',undefined,admin.token);
      const item=cases.cases.find((x:any)=>x.kind==='enterprise_takeover');assert.ok(item);
      await call('/api/v1/platform/account-governance/'+item.id+'/resolve','POST',{resolution:'尚未接管'},admin.token,409);
      await call('/api/v1/platform/accounts/'+founder.id,'PATCH',{status:'active',reason:'解除限制'},admin.token);
      founder.token=(await createSession(founder.id,workspace)).token;
      await call('/api/v1/platform/account-governance/'+item.id+'/resolve','POST',{resolution:'管理员已恢复'},admin.token);
      const preview=await call('/api/v1/enterprise/leave-preview','GET',undefined,member.token);assert.equal(preview.blockers.length,0);
      await call('/api/v1/enterprise/leave','POST',{},member.token);
      await call('/api/auth/me','GET',undefined,member.token,401);
      assert.equal((await query("SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2",[member.id,workspace]))!.rows[0].status,'removed');
    });
    await t.test('legacy platform enterprise detach requires password without losing governance identity',async()=>{
      const actor=await fixture(true);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')",[actor.id,workspace]);
      actor.token=(await createSession(actor.id,workspace)).token;
      const preview=await call('/api/v1/enterprise/leave-preview','GET',undefined,actor.token);assert.equal(preview.requiresPassword,true);
      await call('/api/v1/enterprise/leave','POST',{},actor.token,400);
      await call('/api/v1/enterprise/leave','POST',{currentPassword:'wrong-password'},actor.token,400);
      await call('/api/v1/enterprise/leave','POST',{currentPassword:password},actor.token);
      assert.equal((await query('SELECT count(*)::int n FROM platform_administrators WHERE user_id=$1',[actor.id]))!.rows[0].n,1);
      assert.equal((await query('SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2',[actor.id,workspace]))!.rows[0].status,'removed');
    });
    await t.test('closure is gated, uses a dedicated code, revokes sessions and keeps enterprise resources',async()=>{
      const user=await fixture();await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user.id,workspace]);user.token=(await createSession(user.id,workspace)).token;
      await query('UPDATE users SET phone=$2 WHERE id=$1',[user.id,'13800138000']);
      const taskId=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,idempotency_key) VALUES($1,$2,$3,'storyboard',$4)",[taskId,workspace,user.id,randomUUID()]);
      const productId=randomUUID();await query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)',[productId,workspace,'企业产品']);
      process.env.ACCOUNT_CLOSURE_ENABLED='false';
      await call('/api/auth/account/closure-verification-code','POST',{email:user.email,currentPassword:password},user.token,503);
      process.env.ACCOUNT_CLOSURE_ENABLED='true';
      await call('/api/auth/account/closure-verification-code','POST',{email:user.email,currentPassword:'wrong'},user.token,400);
      const resultToken=randomUUID().replaceAll('-',''),commandKey=randomUUID();
      const payload={email:user.email,currentPassword:password,verificationCode:'123456',confirmation:'注销账号',resultToken,commandKey};
      await query("INSERT INTO registration_email_verification_codes(email,purpose,code_hash,expires_at,subject_user_id,source_email) VALUES($1,'password_change',$2,now()+interval '10 minutes',$3,$1)",[user.email,hashAccountVerificationCode(user.email,'123456',{purpose:'password_change',userId:user.id,currentEmail:user.email}),user.id]);
      await call('/api/auth/account/closure','POST',payload,user.token,400);
      await call('/api/auth/account/closure-verification-code','POST',{email:user.email,currentPassword:password},user.token);
      payload.verificationCode=mail.at(-1).text.match(/\b(\d{6})\b/)[1];
      const closed=await call('/api/auth/account/closure','POST',payload,user.token);
      assert.equal((await lifecycle(user.id)).lifecycle_status,'closure_pending');
      await call('/api/auth/account/closure','POST',payload,'');
      await call('/api/auth/me','GET',undefined,user.token,401);
      await call('/api/auth/login','POST',{email:user.email,password},'',401);
      await assert.rejects(createSession(user.id,null));
      await call('/api/v1/admin/users/'+user.id,'PATCH',{status:'active',reason:'不能恢复注销'},admin.token,403);
      await assert.rejects(query("INSERT INTO generation_tasks(workspace_id,created_by,task_type,idempotency_key) VALUES($1,$2,'storyboard',$3)",[workspace,user.id,randomUUID()]));
      await sweepAccountLifecycle(30);
      const row=await lifecycle(user.id);assert.equal(row.lifecycle_status,'closed');assert.equal(row.phone,null);assert.equal(row.password_hash,null);assert.notEqual(row.email,user.email);
      assert.ok(mail.some(item=>item.to===user.email&&item.subject.endsWith('账号注销已完成')));
      assert.equal((await query("SELECT payload ? 'recipient' retained FROM account_lifecycle_jobs WHERE id=$1",[closed.id]))!.rows[0].retained,false);
      assert.equal((await query('SELECT status FROM generation_tasks WHERE id=$1',[taskId]))!.rows[0].status,'cancelled');
      assert.equal((await query('SELECT count(*)::int n FROM products WHERE id=$1',[productId]))!.rows[0].n,1);
      assert.equal((await call('/api/auth/account/closure-result','POST',{id:closed.id,resultToken})).status,'closed');
      await call('/api/auth/account/closure-result','POST',{id:closed.id,resultToken:randomUUID().replaceAll('-','')},'',404);
      assert.equal((await call('/api/auth/account/closure-result','POST',{commandKey,resultToken})).status,'closed');
    });
    await t.test('suspended users have a credential-only closure channel without restoring platform access',async()=>{
      const user=await fixture();await call('/api/v1/admin/users/'+user.id,'PATCH',{status:'suspended',reason:'安全风险'},admin.token);
      await call('/api/auth/account/closure-verification-code','POST',{email:user.email,currentPassword:password});
      const code=mail.at(-1).text.match(/\b(\d{6})\b/)[1];
      await call('/api/auth/account/closure','POST',{email:user.email,currentPassword:password,verificationCode:code,confirmation:'注销账号',resultToken:randomUUID().replaceAll('-',''),commandKey:randomUUID()});
      assert.equal((await lifecycle(user.id)).lifecycle_status,'closure_pending');
    });
    await t.test('platform handover transfers authority explicitly and revokes both old sessions',async()=>{
      const preview=await call('/api/auth/account/closure-preview','GET',undefined,otherAdmin.token);assert.ok(preview.blockers.some((b:any)=>b.code==='PLATFORM_HANDOVER_REQUIRED'));
      await call('/api/v1/platform/platform-role/handover','POST',{email:founder.email,currentPassword:password},otherAdmin.token,409);
      await call('/api/v1/platform/platform-role/handover','POST',{email:ordinary.email,currentPassword:'wrong'},otherAdmin.token,400);
      await call('/api/v1/platform/platform-role/handover','POST',{email:ordinary.email,currentPassword:password},otherAdmin.token);
      await call('/api/auth/me','GET',undefined,otherAdmin.token,401);
      assert.equal((await query('SELECT count(*)::int n FROM platform_administrators WHERE user_id=$1',[ordinary.id]))!.rows[0].n,1);
    });
    await t.test('failed notices are durable and retryable, without rolling back account suspension',async()=>{
      transport.mock.mockImplementation(()=>({sendMail:async()=>{throw Object.assign(Error('do not leak smtp password'),{responseCode:550});}}) as any);
      const user=await fixture();await call('/api/v1/admin/users/'+user.id,'PATCH',{status:'suspended',reason:'安全风险'},admin.token);
      await sweepAccountLifecycle(30);
      const jobs=(await call('/api/v1/platform/account-governance','GET',undefined,admin.token)).jobs;
      assert.ok(jobs.length>0);assert.ok(jobs.every((j:any)=>!j.last_error.includes('password')));
      await call('/api/v1/platform/account-lifecycle-jobs/'+jobs[0].id+'/retry','POST',{revision:jobs[0].revision},admin.token);
      await call('/api/auth/me','GET',undefined,user.token,401);
      await query("UPDATE account_lifecycle_jobs SET created_at=now()-interval '8 days',attempts=5,status='failed' WHERE id=$1",[jobs[0].id]);
      await sweepAccountLifecycle(30);
      assert.equal((await query("SELECT payload ? 'recipient' retained FROM account_lifecycle_jobs WHERE id=$1",[jobs[0].id]))!.rows[0].retained,false);
      await call('/api/v1/platform/account-lifecycle-jobs/'+jobs[0].id+'/retry','POST',{revision:jobs[0].revision},admin.token,410);
    });
    await t.test('delayed access cleanup never cancels work submitted after reactivation',async()=>{
      const user=await fixture();
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user.id,workspace]);
      const before=randomUUID(),after=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,idempotency_key) VALUES($1::uuid,$2,$3,'storyboard',$1::text)",[before,workspace,user.id]);
      await call('/api/v1/admin/users/'+user.id,'PATCH',{status:'suspended',reason:'安全风险'},admin.token);
      await call('/api/v1/admin/users/'+user.id,'PATCH',{status:'active',reason:'解除限制'},admin.token);
      await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,idempotency_key) VALUES($1::uuid,$2,$3,'storyboard',$1::text)",[after,workspace,user.id]);
      await sweepAccountLifecycle(30);
      assert.equal((await query('SELECT status FROM generation_tasks WHERE id=$1',[before]))!.rows[0].status,'cancelled');
      assert.equal((await query('SELECT status FROM generation_tasks WHERE id=$1',[after]))!.rows[0].status,'queued');
    });
    await t.test('automatic timeout and crash recovery preserve receipts without requeueing suspended actors',async()=>{
      const user=await fixture();
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user.id,workspace]);
      const expired=randomUUID(),interrupted=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,idempotency_key,status,started_at,timeout_seconds,updated_at,parameters,input_snapshot) VALUES($1,$2,$3,'storyboard',$4,'running',now()-interval '2 hours',60,now()-interval '3 minutes','{}','{}'),($5,$2,$3,'product-video',$6,'running',now()-interval '3 minutes',3600,now()-interval '3 minutes','{\"renderMode\":\"ai-original\"}','{\"receipt\":\"preserve\"}')",[expired,workspace,user.id,randomUUID(),interrupted,randomUUID()]);
      await call('/api/v1/admin/users/'+user.id,'PATCH',{status:'suspended',reason:'安全风险'},admin.token);
      await recoverInterruptedGenerations();
      await sweepTimedOutGenerationTasks();
      const tasks=(await query('SELECT status,error_code,input_snapshot FROM generation_tasks WHERE id=ANY($1::uuid[])',[[expired,interrupted]]))!.rows;
      assert.ok(tasks.every(row=>row.status==='failed'&&row.error_code==='ACCOUNT_ACCESS_REVOKED'));
      assert.ok(tasks.some(row=>row.input_snapshot.receipt==='preserve'));
    });
    await t.test('two platform administrators cannot concurrently disable each other and remove all governance',async()=>{
      const left=await fixture(true),right=await fixture(true);
      await query('DELETE FROM platform_administrators WHERE user_id<>ALL($1::uuid[])',[[left.id,right.id]]);
      const responses=await Promise.all([
        app.inject({method:'PATCH',url:'/api/v1/admin/users/'+right.id,headers:{authorization:'Bearer '+left.token},payload:{status:'suspended',reason:'安全风险'}}),
        app.inject({method:'PATCH',url:'/api/v1/admin/users/'+left.id,headers:{authorization:'Bearer '+right.token},payload:{status:'suspended',reason:'安全风险'}}),
      ]);
      assert.equal(responses.filter(item=>item.statusCode===200).length,1);
      assert.equal((await query("SELECT count(*)::int n FROM platform_administrators a LEFT JOIN user_access_policies p ON p.user_id=a.user_id WHERE COALESCE(p.status,'active')='active' AND COALESCE(p.can_use_platform,true)"))!.rows[0].n,1);
    });
  }finally{
    transport.mock.restore();for(const name of names){if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];}
    restoreSecret();await app.close();await dispose();
  }
});
