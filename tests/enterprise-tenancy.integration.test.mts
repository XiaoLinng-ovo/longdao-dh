import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { hashPassword } from '../apps/server/src/infrastructure/password.ts';
import { requireEnterpriseCapability } from '../apps/server/src/infrastructure/ai-providers/enterprise-config.ts';
import { acquireSpeechSlot } from '../apps/server/src/infrastructure/speech-tenancy.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';
import { createQuote, reserveTask } from '../apps/server/src/modules/billing/service.ts';
import { assertGenerationAccess } from '../apps/server/src/workers/generation-progress.ts';
import { withTaskAccess } from '../apps/server/src/infrastructure/task-access-context.ts';
import { videoConfig } from '../apps/server/src/modules/fission-original.ts';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';

test('enterprise identity, invitation, AI and speech boundaries', { skip: !process.env.DATABASE_URL, timeout: 90000 }, async t => {
  const dispose = await billingTestDatabase(), restore = useTestEmailVerificationSecret();
  const app = buildApp(); app.log.level = 'silent';
  const platform = randomUUID();
  let token = '';
  const call = async (method: any, url: string, payload?: unknown, status = 200, code?: string) => {
    const response = await app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, status, response.body);
    const result = response.json();
    if (code) assert.equal(result.error?.code, code, response.body);
    return result.data;
  };
  const accept = async (invitation: any) => {
    await createRegistrationVerificationCode(invitation.email);
    const response = await app.inject({ method: 'POST', url: '/api/auth/enterprise/accept', payload: {
      code: invitation.code, email: invitation.email, password: 'Tenant-Test-Password-123', displayName: 'Test member', verificationCode: '123456',
    } });
    assert.equal(response.statusCode, 200, response.body);
    const user = (await query('SELECT id FROM users WHERE email=$1', [invitation.email]))!.rows[0];
    return { id: user.id as string, token: (await createSession(user.id, response.json().data.workspaceId)).token };
  };
  try {
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [platform, `platform-${platform}@example.test`, 'Platform']);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [platform]);
    await query('UPDATE users SET password_hash=$2 WHERE id=$1', [platform, await hashPassword('Platform-Test-Password-123')]);
    await query('INSERT INTO platform_billing_operators(user_id) VALUES($1)', [platform]);
    const platformToken = (await createSession(platform, null)).token;
    token = platformToken;
    const a = await call('POST', '/api/v1/platform/enterprises', { name: 'Enterprise A', adminEmail: `admin-a-${platform}@example.test` }, 201);
    const b = await call('POST', '/api/v1/platform/enterprises', { name: 'Enterprise B', adminEmail: `admin-b-${platform}@example.test` }, 201);
    const adminA = await accept(a.invitation), adminB = await accept(b.invitation);
    await query("UPDATE billing_accounts SET plan_code='all_features',subscription_until=now()+interval '30 days'");
    token = adminA.token;
    const invitation = await call('POST', '/api/v1/enterprise/invitations', { email: `employee-${platform}@example.test` });
    const employee = await accept(invitation);
    await t.test('platform governance never grants an enterprise workspace or changes its session', async () => {
      token=platformToken;
      await call('POST','/api/v1/platform/context',{workspaceId:a.workspaceId},410,'PLATFORM_CONTEXT_RETIRED');
      assert.equal((await call('GET','/api/auth/me')).workspaceId,null);
      await call('POST','/api/auth/login',{email:`platform-${platform}@example.test`,password:'Platform-Test-Password-123',workspaceId:a.workspaceId},403,'WORKSPACE_ACCESS_DENIED');
      assert.equal((await call('POST','/api/auth/login',{email:`platform-${platform}@example.test`,password:'Platform-Test-Password-123'})).workspaceId,null);
      await call('GET','/api/v1/enterprise',undefined,403,'WORKSPACE_ACCESS_DENIED');
      await assert.rejects(createSession(platform,a.workspaceId),{code:'ACCOUNT_UNAVAILABLE'});
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[platform,a.workspaceId]);
      const stale=(await createSession(platform,a.workspaceId)).token;
      await query('DELETE FROM memberships WHERE user_id=$1 AND workspace_id=$2',[platform,a.workspaceId]);
      token=stale;
      const me=await call('GET','/api/auth/me');
      assert.equal(me.workspaceId,null);assert.equal(me.organizationId,null);assert.equal(me.organizationName,null);
      for(const path of ['/api/v1/enterprise','/api/v1/enterprise/ai','/api/v1/creation-history','/api/v1/resource-center','/api/v1/generation-tasks']) {
        await call('GET',path,undefined,403,'WORKSPACE_ACCESS_DENIED');
      }
      await call('GET','/api/v1/platform/enterprises');await call('GET','/api/v1/platform/accounts');
      await call('GET','/api/v1/admin/users');
      await call('GET','/api/v1/admin/ai-config');
      await call('GET','/api/v1/admin/ai-capabilities',undefined,403,'WORKSPACE_ACCESS_DENIED');
      await call('POST',`/api/v1/admin/users/${adminA.id}/credits`,{workspaceId:a.workspaceId,credits:1,reason:'Retired entry',idempotencyKey:randomUUID()},410,'CREDIT_ALLOCATION_RETIRED');
      await call('GET','/api/v1/platform-billing');
      await call('POST','/api/v1/platform-billing/products',{name:'Full feature security test',priceFen:100,credits:0,planCode:'all_features',durationDays:30,enabled:true});
      assert.equal((await call('GET','/api/auth/me')).workspaceId,null);
    });
    await t.test('platform members are limited to their actual workspace role and lose access immediately', async () => {
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[platform,a.workspaceId]);
      token=(await createSession(platform,a.workspaceId)).token;
      assert.equal((await call('GET','/api/v1/enterprise')).role,'brand_operator');
      await call('GET','/api/v1/enterprise/members',undefined,403,'FORBIDDEN');
      assert.equal((await call('GET','/api/v1/billing')).scope,'personal');
      await query("UPDATE memberships SET role='platform_admin' WHERE user_id=$1 AND workspace_id=$2",[platform,a.workspaceId]);
      await call('GET','/api/v1/enterprise/members');
      await call('GET',`/api/v1/workspaces/${b.workspaceId}/members`,undefined,403,'CROSS_ENTERPRISE_ACCESS_DENIED');
      await call('POST','/api/v1/role-bindings',{workspaceId:b.workspaceId,membershipId:randomUUID(),roleId:randomUUID()},403,'CROSS_ENTERPRISE_ACCESS_DENIED');
      const task=randomUUID();
      await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key) VALUES($1::uuid,$2,$3,'storyboard','running',$1::text)`,[task,a.workspaceId,platform]);
      await assertGenerationAccess(task,a.workspaceId);
      for(const status of ['disabled','removed']) {
        await query('UPDATE memberships SET status=$3 WHERE user_id=$1 AND workspace_id=$2',[platform,a.workspaceId,status]);
        assert.equal((await call('GET','/api/auth/me')).workspaceId,null);
        await call('GET','/api/v1/enterprise/ai',undefined,403,'WORKSPACE_ACCESS_DENIED');
        await assert.rejects(assertGenerationAccess(task,a.workspaceId),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      }
      await query("UPDATE memberships SET status='active' WHERE user_id=$1 AND workspace_id=$2",[platform,a.workspaceId]);
      await query("UPDATE organizations SET status='suspended' WHERE id=$1",[a.id]);
      await call('GET','/api/v1/enterprise',undefined,403,'WORKSPACE_ACCESS_DENIED');
      await assert.rejects(assertGenerationAccess(task,a.workspaceId),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      await query("UPDATE organizations SET status='active' WHERE id=$1",[a.id]);
      await query('DELETE FROM memberships WHERE user_id=$1 AND workspace_id=$2',[platform,a.workspaceId]);
      await call('GET','/api/v1/enterprise',undefined,403,'WORKSPACE_ACCESS_DENIED');
      await assert.rejects(assertGenerationAccess(task,a.workspaceId),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      await query('DELETE FROM generation_tasks WHERE id=$1',[task]);
    });
    await t.test('enterprise admin never receives platform authority or infrastructure secrets', async () => {
      token = adminA.token;
      await call('GET', '/api/v1/platform/enterprises', undefined, 403, 'PLATFORM_ADMIN_REQUIRED');
      await call('GET', '/api/v1/settings/api-credentials', undefined, 403);
      await call('GET', '/api/v1/ai-model-configs', undefined, 403);
      await call('GET', `/api/v1/workspaces/${b.workspaceId}/members`, undefined, 403);
      await call('POST', '/api/v1/enterprise/invitations', { email: 'new-admin@example.test', role: 'tenant_admin' });
      const speech = await call('GET', '/api/v1/fission-pipeline/config');
      assert.doesNotMatch(JSON.stringify(speech), /apiKey|baseUrl|gatewayToken|Bearer/);
      token = employee.token;
      await call('GET', '/api/v1/enterprise/members', undefined, 403);
      await call('PUT', '/api/v1/enterprise/ai', { expectedRevision: 0,enabled:true }, 403);
      assert.equal((await call('GET', '/api/v1/billing')).scope, 'personal');
    });
    await t.test('enterprise keys are encrypted, fixed-origin, capability scoped and revision protected', async () => {
      token = platformToken;
      await call('PUT', '/api/v1/platform/model-catalog', { model: 'test-chat', capabilities: ['storyboard'], enabled: true });
      await call('PUT', '/api/v1/platform/model-catalog', { model: 'test-image', capabilities: ['reference_image_edit'], enabled: true });
      token = adminA.token;
      const configA=(await call('POST','/api/v1/enterprise/ai/configs',{name:'A chat',model:'test-chat',apiKey:'tenant-a-secret-test',enabled:true})).configs[0];
      await call('PUT','/api/v1/enterprise/ai',{expectedRevision:0,enabled:true});
      await call('PUT','/api/v1/enterprise/ai/bindings/storyboard',{configId:configA.id,expectedRevision:0,expectedConfigRevision:1});
      await call('PUT','/api/v1/enterprise/ai',{expectedRevision:0,enabled:true},409,'AI_CONFIG_CHANGED');
      await call('PUT','/api/v1/enterprise/ai/bindings/video_generation',{configId:configA.id,expectedRevision:0,expectedConfigRevision:1},409,'MODEL_CAPABILITY_INVALID');
      const view=await call('GET','/api/v1/enterprise/ai');
      assert.equal(view.baseUrl,'https://ai.longdaoec.com');assert.doesNotMatch(JSON.stringify(view),/tenant-a-secret-test|ciphertext|authTag/);
      assert.doesNotMatch(JSON.stringify((await query('SELECT secret FROM enterprise_ai_configs WHERE organization_id=$1',[a.id]))!.rows),/tenant-a-secret-test/);
      assert.equal((await requireEnterpriseCapability(a.workspaceId,'storyboard')).apiKey,'tenant-a-secret-test');
      await assert.rejects(requireEnterpriseCapability(b.workspaceId,'storyboard'),{code:'ENTERPRISE_AI_NOT_CONFIGURED'});
      token=adminB.token;
      const configB=(await call('POST','/api/v1/enterprise/ai/configs',{name:'B chat',model:'test-chat',apiKey:'tenant-b-secret-test',enabled:true})).configs[0];
      await call('PUT','/api/v1/enterprise/ai',{expectedRevision:0,enabled:true});
      await call('PUT','/api/v1/enterprise/ai/bindings/storyboard',{configId:configB.id,expectedRevision:0,expectedConfigRevision:1});
      assert.equal((await requireEnterpriseCapability(b.workspaceId,'storyboard')).apiKey,'tenant-b-secret-test');
      token = platformToken;
      await call('PUT', '/api/v1/platform/model-catalog', { model: 'test-chat', capabilities: ['storyboard'], enabled: false });
      await assert.rejects(requireEnterpriseCapability(a.workspaceId, 'storyboard'), { code: 'MODEL_CAPABILITY_INVALID' });
    });
    await t.test('members cannot cross enterprises and disable is enforced on existing sessions', async () => {
      token = adminA.token;
      const members = (await call('GET', '/api/v1/enterprise/members')).items;
      const member = members.find((m: any) => m.userId === employee.id);
      assert.ok(member);
      token = adminB.token;
      await call('PATCH', `/api/v1/enterprise/members/${member.id}`, { status: 'disabled' }, 404);
      const otherInvite = await call('POST', '/api/v1/enterprise/invitations', { email: invitation.email });
      token = '';
      await call('POST', '/api/auth/enterprise/accept', { code: otherInvite.code, email: otherInvite.email, password: 'Tenant-Test-Password-123' }, 409, 'ENTERPRISE_TRANSFER_CONFIRMATION_REQUIRED');
      token = adminA.token;
      await call('PATCH', `/api/v1/enterprise/members/${member.id}`, { status: 'disabled' });
      token = employee.token;
      await call('GET', '/api/v1/enterprise', undefined, 401);
      token = adminA.token;
      await call('PATCH', `/api/v1/enterprise/members/${member.id}`, { status: 'active' });
      employee.token = (await createSession(employee.id, a.workspaceId)).token;
      token = employee.token;
      assert.equal((await call('GET', '/api/v1/enterprise')).id, a.id);
      token = platformToken;
      await call('PATCH', `/api/v1/platform/accounts/${adminA.id}`, { status: 'suspended', reason: '安全风险' }, 409, 'LAST_ENTERPRISE_ADMIN');
      await call('PATCH', `/api/v1/platform/enterprises/${a.id}`, { status: 'suspended' });
      token = adminA.token;
      await call('GET', '/api/v1/enterprise', undefined, 401);
      await assert.rejects(requireEnterpriseCapability(a.workspaceId, 'storyboard'), { code: 'ENTERPRISE_SUSPENDED' });
      token = platformToken;
      await call('PATCH', `/api/v1/platform/enterprises/${a.id}`, { status: 'active' });
    });
    await t.test('speech quota reserves capacity and failed calls release it', async () => {
      token = platformToken;
      await call('PUT', `/api/v1/platform/enterprises/${a.id}/speech`, { enabled: true, asrSeconds: 2, ocrSeconds: 0, ttsCharacters: 5 });
      const finish = await acquireSpeechSlot(a.workspaceId, 'tts', 5);
      await assert.rejects(acquireSpeechSlot(a.workspaceId, 'tts', 1), { code: 'SPEECH_QUOTA_EXCEEDED' });
      await finish(false);
      const finish2 = await acquireSpeechSlot(a.workspaceId, 'tts', 5);
      await finish2(true);
      await assert.rejects(acquireSpeechSlot(a.workspaceId, 'tts', 1), { code: 'SPEECH_QUOTA_EXCEEDED' });
      await assert.rejects(acquireSpeechSlot(a.workspaceId, 'ocr', 1), { code: 'SPEECH_QUOTA_EXCEEDED' });
      const finishB = await acquireSpeechSlot(b.workspaceId, 'tts', 1); await finishB(true);
    });
    await t.test('enterprise administrators cannot inspect or edit another creators private creations', async () => {
      const batch=randomUUID(),foreign=randomUUID();
      await query(`INSERT INTO fission_batches(id,workspace_id,created_by,request_key,selection_key,title) VALUES($1::uuid,$2,$3,$1::text,'test','Employee creation')`,[batch,a.workspaceId,employee.id]);
      await query(`INSERT INTO fission_batches(id,workspace_id,created_by,request_key,selection_key,title) VALUES($1::uuid,$2,$3,$1::text,'test','Foreign creation')`,[foreign,b.workspaceId,adminB.id]);
      token=adminA.token;
      assert.equal((await call('GET','/api/v1/creation-history')).items.some((row:any)=>row.id===batch),false);
      await call('GET',`/api/v1/fission-batches/${batch}`,undefined,404);
      await call('PATCH',`/api/v1/fission-batches/${batch}/metadata`,{title:'Reviewed by admin'},404);
      await call('GET',`/api/v1/fission-batches/${foreign}`,undefined,404);
      await call('PATCH',`/api/v1/fission-batches/${foreign}/metadata`,{title:'Forbidden'},404);
      token=employee.token;
      assert.equal((await call('GET',`/api/v1/fission-batches/${batch}`)).title,'Employee creation');
    });
    await t.test('BYOK subscription confirmations cost zero without rate approval and reject legacy quotes', async () => {
      const user={id:employee.id,workspaceId:a.workspaceId},input={type:'storyboard'};
      token=adminA.token;
      await call('PUT','/api/v1/platform/service-rates',{service:'storyboard',name:'Test',credits:3},403);
      token=platformToken;
      await call('PUT','/api/v1/platform/service-rates',{service:'storyboard',name:'Test',credits:3},410);
      assert.deepEqual((await call('GET','/api/v1/platform/service-rates')).items,[]);
      const quote=await withTransaction(c=>createQuote(c,user,input));
      assert.equal(quote.required,true);assert.equal(quote.maxCredits,0);
      assert.equal(quote.costBreakdown.platformCharge,0);assert.equal(quote.costBreakdown.upstreamBilling,'enterprise-key');
      await query('UPDATE billing_quotes SET cost_breakdown=NULL WHERE id=$1',[quote.id]);
      await assert.rejects(withTransaction(c=>reserveTask(c,user,randomUUID(),input,quote.id)),{code:'BILLING_QUOTE_RECONFIRM_REQUIRED'});
    });
    await t.test('running task checkpoints stop after creator access is revoked', async () => {
      const task=randomUUID();
      await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key) VALUES($1::uuid,$2,$3,'storyboard','running',$1::text)`,[task,a.workspaceId,employee.id]);
      await assertGenerationAccess(task,a.workspaceId);
      await query(`UPDATE memberships SET status='disabled' WHERE user_id=$1 AND workspace_id=$2`,[employee.id,a.workspaceId]);
      await assert.rejects(assertGenerationAccess(task,a.workspaceId),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      await query(`UPDATE memberships SET status='active' WHERE user_id=$1 AND workspace_id=$2`,[employee.id,a.workspaceId]);
      await assertGenerationAccess(task,a.workspaceId);
      await assert.rejects(assertGenerationAccess(task,b.workspaceId),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
    });
    await t.test('public registration requires email verification', async () => {
      token = '';
      await call('POST', '/api/auth/register', { email: 'public@example.test', password: 'Public-Registration-123', displayName: 'No' }, 400);
    });
    await t.test('video requests stop before network access when the enterprise configuration is revoked', async () => {
      token=platformToken;
      await call('PUT','/api/v1/platform/model-catalog',{model:'test-video',capabilities:['video_generation'],enabled:true});
      token=adminA.token;
      const current=await call('GET','/api/v1/enterprise/ai');
      const created=await call('POST','/api/v1/enterprise/ai/configs',{name:'video',model:'test-video',apiKey:'tenant-video-secret',enabled:true});
      const video=created.configs.find((c:any)=>c.name==='video');
      await call('PUT','/api/v1/enterprise/ai/bindings/video_generation',{configId:video.id,expectedRevision:0,expectedConfigRevision:video.revision});
      const config=await videoConfig(a.workspaceId);
      await config.beforeRequest();
      await call('PUT','/api/v1/enterprise/ai',{expectedRevision:current.revision,enabled:false,confirmAffected:true});
      await assert.rejects(generateOriginalClip({config,prompt:'',reference:Buffer.alloc(0),seconds:5,existingJobId:'saved-provider-job',onSubmitted:async()=>{throw new Error('must never resubmit');}}),{code:'AI_CONFIG_REVOKED'});
    });
    await t.test('queued speech releases quota when the current task loses access', async () => {
      const finish=await acquireSpeechSlot(b.workspaceId,'tts',1);
      let allowed=true;
      const waiting=withTaskAccess(async()=>{if(!allowed)throw Object.assign(new Error('revoked'),{code:'TEST_ACCESS_REVOKED'});},()=>acquireSpeechSlot(b.workspaceId,'asr',1));
      const rejected=assert.rejects(waiting,{code:'TEST_ACCESS_REVOKED'});
      await new Promise(resolve=>setTimeout(resolve,100));allowed=false;
      await rejected;await finish(false);
      assert.equal((await query("SELECT count(*)::int AS n FROM enterprise_speech_jobs WHERE workspace_id=$1 AND status IN ('running','queued')",[b.workspaceId]))!.rows[0].n,0);
    });
  } finally { await app.close(); await dispose(); restore(); }
});
