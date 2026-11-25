import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { hashPassword, verifyPassword } from '../apps/server/src/infrastructure/password.ts';
import { billingTestDatabase } from './billing-test-database.mts';
import { createRegistrationVerificationCode, useTestEmailVerificationSecret } from './registration-email-verification-test-helper.mts';

test('enterprise invitation lifecycle and account safety', {skip:!process.env.DATABASE_URL,timeout:90000}, async t=>{
  const dispose=await billingTestDatabase(),restore=useTestEmailVerificationSecret(),app=buildApp();app.log.level='silent';
  const configured=process.env.ENTERPRISE_INVITE_WEB_ORIGIN;
  const organization=randomUUID(),workspace=randomUUID(),admin=randomUUID();
  let adminToken='';
  const call=async(path:string,body:unknown,expected=200,headers:Record<string,string>={},remoteAddress='192.0.2.1')=>{
    const response=await app.inject({method:'POST',url:'/api/'+path,payload:body,headers,remoteAddress});
    assert.equal(response.statusCode,expected,response.body);return response;
  };
  const invite=async(email?:string)=> (await call('v1/enterprise/invitations',{email},200,{authorization:'Bearer '+adminToken})).json().data;
  const preview=async(code:string)=> (await call('auth/enterprise/preview',{code})).json().data;
  const accept=async(code:string,extra:Record<string,unknown>={},status=200,headers:Record<string,string>={})=>{
    const data=await preview(code);
    if(data.accountMode==='new' && (extra.password as string)?.length>=12) {
      await createRegistrationVerificationCode(data.email);
      extra={...extra,verificationCode:'123456'};
    }
    return call('auth/enterprise/accept',{code,...extra},status,headers);
  };
  const user=async(email:string,password:string,member=false)=>{
    const id=randomUUID();await query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)',[id,email,'Existing',await hashPassword(password)]);
    if(member)await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[id,workspace]);return id;
  };
  try {
    delete process.env.ENTERPRISE_INVITE_WEB_ORIGIN;
    await query("INSERT INTO organizations(id,name) VALUES($1,'邀请测试企业')",[organization]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'邀请工作台')",[workspace,organization]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,'invite-admin@fixture.invalid','Admin')",[admin]);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[admin,workspace]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[organization,admin]);
    adminToken=(await createSession(admin,workspace)).token;
    await t.test('unbound invitations persist for 72 hours, require login, and remain single-use',async()=>{
      const isolatedCall=(path:string,body:unknown,expected=200,headers:Record<string,string>={})=>call(path,body,expected,headers,'192.0.2.88');
      const first=await invite(),second=await invite();
      assert.equal(first.email,null);assert.equal((await preview(first.code)).accountMode,'authenticated');
      const stored=(await query('SELECT token_secret,expires_at-created_at AS lifetime FROM enterprise_invitations WHERE id=$1',[first.id])).rows[0];
      assert.doesNotMatch(JSON.stringify(stored.token_secret),new RegExp(first.code));
      assert.equal(stored.lifetime.days,3);
      const list=async(token=adminToken)=>app.inject({method:'GET',url:'/api/v1/enterprise/members',headers:{authorization:'Bearer '+token}});
      const listed=await list();assert.equal(listed.headers['cache-control'],'no-store');
      assert.equal(listed.json().data.invitations.find((item:any)=>item.id===first.id).code,first.code);
      assert.equal(listed.json().data.invitations.find((item:any)=>item.id===second.id).code,second.code);
      assert.doesNotMatch(listed.body,/tokenSecret|ciphertext|token_hash/);
      assert.equal((await isolatedCall('auth/enterprise/accept',{code:first.code},401)).json().error.code,'INVITATION_LOGIN_REQUIRED');
      await isolatedCall('auth/enterprise/email-code',{code:first.code},401);
      const member=await user('unbound-member@fixture.invalid','member123',true),token=(await createSession(member,workspace)).token;
      assert.equal((await list(token)).statusCode,403);
      const anonymous=await app.inject({method:'GET',url:'/api/v1/enterprise/members'});assert.equal(anonymous.statusCode,401);
      const accepted=await isolatedCall('auth/enterprise/accept',{code:first.code},200,{authorization:'Bearer '+token});
      assert.equal(accepted.json().data.workspaceId,workspace);
      await isolatedCall('auth/enterprise/accept',{code:first.code},200,{authorization:'Bearer '+token});
      await isolatedCall('auth/enterprise/accept',{code:first.code},400,{authorization:'Bearer '+adminToken});
      assert.equal((await list()).json().data.invitations.find((item:any)=>item.id===first.id).code,undefined);
      const replaced=(await isolatedCall('v1/enterprise/invitations',{replaceInvitationId:second.id},200,{authorization:'Bearer '+adminToken})).json().data;
      assert.equal((await preview(second.code)).status,'revoked');
      assert.equal((await preview(replaced.code)).status,'pending');
      await query("UPDATE enterprise_invitations SET expires_at=now()-interval '1 second' WHERE id=$1",[replaced.id]);
      assert.equal((await preview(replaced.code)).status,'expired');
      assert.equal((await list()).json().data.invitations.find((item:any)=>item.id===replaced.id).code,undefined);
      await isolatedCall('auth/enterprise/accept',{code:replaced.code},400,{authorization:'Bearer '+token});
      const racing=await invite();
      const contenders=await Promise.all([token,adminToken].map(authorization=>app.inject({method:'POST',url:'/api/auth/enterprise/accept',payload:{code:racing.code},headers:{authorization:'Bearer '+authorization},remoteAddress:'192.0.2.89'})));
      assert.deepEqual(contenders.map(response=>response.statusCode).sort(),[200,400]);
      const legacy=await invite('legacy@fixture.invalid');
      await query('UPDATE enterprise_invitations SET token_secret=NULL WHERE id=$1',[legacy.id]);
      assert.equal((await list()).json().data.invitations.find((item:any)=>item.id===legacy.id).code,undefined);
      assert.equal((await preview(legacy.code)).status,'pending');
    });
    await t.test('preflight derives trusted metadata, creates new account, and never exposes stored hash',async()=>{
      const invitation=await invite('new@fixture.invalid');assert.equal(invitation.role,'brand_operator');
      const data=await preview(invitation.code);assert.equal(data.enterpriseName,'邀请测试企业');assert.equal(data.accountMode,'new');assert.equal(data.status,'pending');assert.equal(data.email,invitation.email);
      assert.equal((await accept(invitation.code,{email:'wrong@fixture.invalid',password:'New-Password-123'},400)).json().error.code,'INVITATION_INVALID');
      assert.equal((await accept(invitation.code,{password:'short'},400)).json().error.code,'PASSWORD_TOO_SHORT');
      const joined=await accept(invitation.code,{password:'New-Password-123',displayName:'New member'});assert.equal(joined.json().data.workspaceId,workspace);assert.equal(joined.cookies.length,2);
      assert.equal((await preview(invitation.code)).status,'accepted');
      const stored=(await query('SELECT token_hash FROM enterprise_invitations WHERE id=$1',[invitation.id]))!.rows[0];assert.notEqual(stored.token_hash,invitation.code);
      const listed=await app.inject({method:'GET',url:'/api/v1/enterprise/members',headers:{authorization:'Bearer '+adminToken}});
      assert.doesNotMatch(listed.body,new RegExp(invitation.code));assert.doesNotMatch(listed.body,/token_hash/);
    });
    await t.test('existing short passwords are verified, never overwritten, and need no confirmation',async()=>{
      const id=await user('existing@fixture.invalid','old12345'),invitation=await invite('existing@fixture.invalid');
      assert.equal((await preview(invitation.code)).accountMode,'existing');
      assert.equal((await accept(invitation.code,{password:'wrong'},403)).json().error.code,'EXISTING_PASSWORD_REQUIRED');
      await accept(invitation.code,{password:'old12345'});
      const row=(await query('SELECT password_hash FROM users WHERE id=$1',[id]))!.rows[0];assert.ok(await verifyPassword('old12345',row.password_hash));
    });
    await t.test('wrong signed-in identity is rejected without consuming the invitation',async()=>{
      const invitation=await invite('mismatch@fixture.invalid');
      const response=await accept(invitation.code,{password:'New-Password-123'},409,{authorization:'Bearer '+adminToken});
      assert.equal(response.json().error.code,'INVITATION_ACCOUNT_MISMATCH');assert.equal((await preview(invitation.code)).status,'pending');
      const data=(await call('auth/enterprise/preview',{code:invitation.code},200,{authorization:'Bearer '+adminToken})).json().data;
      assert.equal(data.sessionMatches,false);assert.equal(data.sessionEmail,'invite-admin@fixture.invalid');
    });
    await t.test('matching cookie session requires CSRF even with allowed Origin and can confirm without password',async()=>{
      const id=await user('session@fixture.invalid','original123',true),token=(await createSession(id,workspace)).token,invitation=await invite('session@fixture.invalid');
      const headers={cookie:'ld_session='+token+'; ld_csrf=csrf-test',origin:'http://127.0.0.1:5173'};
      assert.equal((await accept(invitation.code,{},403,headers)).json().error.code,'CSRF_TOKEN_INVALID');
      await accept(invitation.code,{},200,{...headers,'x-csrf-token':'csrf-test'});
      const data=(await call('auth/enterprise/preview',{code:invitation.code},200,{authorization:'Bearer '+token})).json().data;
      assert.equal(data.alreadyMember,true);assert.equal(data.sessionMatches,true);
    });
    await t.test('reinvite revokes old codes; revoke and expiry never create users',async()=>{
      const first=await invite('rotate@fixture.invalid'),second=await invite('rotate@fixture.invalid');
      assert.equal((await preview(first.code)).status,'revoked');await accept(first.code,{password:'New-Password-123'},400);
      const revoke=await app.inject({method:'DELETE',url:'/api/v1/enterprise/invitations/'+second.id,headers:{authorization:'Bearer '+adminToken}});assert.equal(revoke.statusCode,200);
      assert.equal((await preview(second.code)).status,'revoked');
      const expired=await invite('expired@fixture.invalid');await query("UPDATE enterprise_invitations SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);
      assert.equal((await preview(expired.code)).status,'expired');await accept(expired.code,{password:'New-Password-123'},400);
      assert.equal((await query("SELECT count(*)::int AS count FROM users WHERE email IN ('rotate@fixture.invalid','expired@fixture.invalid')"))!.rows[0].count,0);
    });
    await t.test('concurrent and repeated acceptance is idempotent for a verified account',async()=>{
      const invitation=await invite('concurrent@fixture.invalid');
      await Promise.all([accept(invitation.code,{password:'New-Password-123'}),accept(invitation.code,{password:'New-Password-123'})]);
      await accept(invitation.code,{password:'New-Password-123'});
      assert.equal((await query('SELECT count(*)::int AS count FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email=$1',[invitation.email]))!.rows[0].count,1);
      assert.equal((await query("SELECT count(*)::int AS count FROM audit_logs WHERE action='enterprise.invitation.accept' AND resource_id=$1",[invitation.id]))!.rows[0].count,1);
    });
    await t.test('an existing account can explicitly transfer enterprises atomically',async()=>{
      const oldOrganization=randomUUID(),oldWorkspace=randomUUID(),memberId=await user('transfer@fixture.invalid','transfer123');
      const backupId=await user('backup@fixture.invalid','backup123');
      await query("INSERT INTO organizations(id,name) VALUES($1,'原企业')",[oldOrganization]);
      await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'原工作台')",[oldWorkspace,oldOrganization]);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$3,'tenant_admin'),($2,$3,'tenant_admin')",[memberId,backupId,oldWorkspace]);
      const oldSession=(await createSession(memberId,oldWorkspace)).token;
      const invitation=await invite('transfer@fixture.invalid');
      assert.equal((await preview(invitation.code)).accountConflict,true);
      assert.equal((await accept(invitation.code,{password:'transfer123'},409)).json().error.code,'ENTERPRISE_TRANSFER_CONFIRMATION_REQUIRED');
      const transferred=await accept(invitation.code,{password:'transfer123',confirmTransfer:true});
      assert.equal(transferred.statusCode,200);
      const memberships=(await query("SELECT w.id AS \"workspaceId\",m.status FROM memberships m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=$1 ORDER BY w.id",[memberId])).rows;
      assert.ok(memberships.some((membership:any)=>membership.workspaceId===oldWorkspace&&membership.status==='removed'));
      assert.ok(memberships.some((membership:any)=>membership.workspaceId===workspace&&membership.status==='active'));
      assert.equal((await query("SELECT revoked_at IS NOT NULL AS revoked FROM sessions WHERE token_hash=encode(digest($1,'sha256'),'hex')",[oldSession])).rows[0].revoked,true);
      assert.equal((await query("SELECT count(*)::int AS count FROM audit_logs WHERE action='enterprise.invitation.transfer_out' AND actor_user_id=$1",[memberId])).rows[0].count,1);
    });
    await t.test('employee transfer rolls back on failure, revokes the old login, and does not restore removed admin privileges',async()=>{
      const oldOrganization=randomUUID(),oldWorkspace=randomUUID(),memberId=await user('employee-transfer@fixture.invalid','transfer123');
      await query("INSERT INTO organizations(id,name) VALUES($1,'员工原企业')",[oldOrganization]);
      await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'员工原工作台')",[oldWorkspace,oldOrganization]);
      await query("INSERT INTO memberships(user_id,workspace_id,role,status) VALUES($1,$2,'brand_operator','active'),($1,$3,'tenant_admin','removed')",[memberId,oldWorkspace,workspace]);
      const oldToken=(await createSession(memberId,oldWorkspace)).token,invitation=await invite('employee-transfer@fixture.invalid');
      const transfer=(extra:Record<string,unknown>,expected=200,headers:Record<string,string>={})=>call('auth/enterprise/accept',{code:invitation.code,confirmTransfer:true,...extra},expected,headers,'192.0.2.20');
      const unchanged=async()=>{
        const rows=(await query('SELECT workspace_id,status,role FROM memberships WHERE user_id=$1',[memberId])).rows;
        assert.equal(rows.find(row=>row.workspace_id===oldWorkspace).status,'active');
        assert.equal(rows.find(row=>row.workspace_id===workspace).status,'removed');
        assert.equal((await app.inject({method:'GET',url:'/api/auth/me',headers:{authorization:'Bearer '+oldToken}})).statusCode,200);
        assert.equal((await preview(invitation.code)).status,'pending');
        assert.equal((await query("SELECT count(*)::int AS count FROM audit_logs WHERE action='enterprise.invitation.transfer_out' AND actor_user_id=$1",[memberId])).rows[0].count,0);
      };
      assert.equal((await transfer({password:'wrong'},403)).json().error.code,'EXISTING_PASSWORD_REQUIRED');
      await unchanged();
      // Fail after the source removal to prove that membership and session changes roll back together.
      await query("ALTER TABLE audit_logs ADD CONSTRAINT fixture_transfer_rollback CHECK (resource_id <> '"+invitation.id+"') NOT VALID");
      try {await transfer({password:'transfer123'},500);await unchanged();}
      finally {await query('ALTER TABLE audit_logs DROP CONSTRAINT fixture_transfer_rollback');}
      await query("UPDATE enterprise_invitations SET expires_at=now()-interval '1 second' WHERE id=$1",[invitation.id]);
      assert.equal((await transfer({password:'transfer123'},400)).json().error.code,'INVITATION_INVALID');
      assert.equal((await query('SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2',[memberId,oldWorkspace])).rows[0].status,'active');
      await query("UPDATE enterprise_invitations SET expires_at=now()+interval '1 day' WHERE id=$1",[invitation.id]);
      const headers={cookie:'ld_session='+oldToken+'; ld_csrf=transfer-csrf','x-csrf-token':'transfer-csrf'};
      await transfer({},200,headers);
      const target=(await query('SELECT status,role FROM memberships WHERE user_id=$1 AND workspace_id=$2',[memberId,workspace])).rows[0];
      assert.deepEqual(target,{status:'active',role:'brand_operator'});
      assert.equal((await app.inject({method:'GET',url:'/api/auth/me',headers:{authorization:'Bearer '+oldToken}})).statusCode,401);
      await transfer({password:'transfer123'});
      assert.equal((await query("SELECT count(*)::int AS count FROM audit_logs WHERE action='enterprise.invitation.transfer_out' AND actor_user_id=$1",[memberId])).rows[0].count,1);
    });
    await t.test('a sole administrator with remaining members cannot leave through an invitation transfer',async()=>{
      const oldOrganization=randomUUID(),oldWorkspace=randomUUID(),memberId=await user('sole-admin@fixture.invalid','transfer123');
      await query("INSERT INTO organizations(id,name) VALUES($1,'唯一管理员原企业')",[oldOrganization]);
      await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'唯一管理员工作台')",[oldWorkspace,oldOrganization]);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[memberId,oldWorkspace]);
      const remaining=await user('remaining-member@fixture.invalid','remaining123');
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[remaining,oldWorkspace]);
      const invitation=await invite('sole-admin@fixture.invalid');
      assert.equal((await accept(invitation.code,{password:'transfer123',confirmTransfer:true},409)).json().error.code,'LAST_ENTERPRISE_ADMIN');
      assert.equal((await query("SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2",[memberId,oldWorkspace])).rows[0].status,'active');
      assert.equal((await preview(invitation.code)).status,'pending');
    });
    await t.test('disabled members cannot reactivate themselves with another invitation',async()=>{
      const id=await user('disabled@fixture.invalid','original123',true),invitation=await invite('disabled@fixture.invalid');
      await query("UPDATE memberships SET status='disabled' WHERE user_id=$1",[id]);
      assert.equal((await accept(invitation.code,{password:'original123'},403)).json().error.code,'MEMBERSHIP_DISABLED');
    });
    await t.test('configured invitation origin is returned, untrusted headers do not control it',async()=>{
      process.env.ENTERPRISE_INVITE_WEB_ORIGIN='https://enterprise.example.test';
      const invitation=await invite('origin@fixture.invalid');assert.equal(invitation.webOrigin,'https://enterprise.example.test');
      process.env.ENTERPRISE_INVITE_WEB_ORIGIN='https://example.test/unsafe';
      await call('v1/enterprise/invitations',{email:'bad-config@fixture.invalid'},503,{authorization:'Bearer '+adminToken,'x-forwarded-host':'evil.test'});
      delete process.env.ENTERPRISE_INVITE_WEB_ORIGIN;
    });
    await t.test('unrecognized code and IP-bound throttling reject guessing',async()=>{
      const code='x'.repeat(43);await call('auth/enterprise/preview',{code},404,{},'192.0.2.90');
      for(let i=0;i<60;i++)await call('auth/enterprise/preview',{code},i===59?429:404,{'x-forwarded-for':'198.51.100.'+i},'192.0.2.90');
      for(let i=0;i<21;i++)await call('auth/enterprise/accept',{code},i===20?429:400,{},'192.0.2.91');
    });
  } finally {
    if(configured===undefined)delete process.env.ENTERPRISE_INVITE_WEB_ORIGIN;else process.env.ENTERPRISE_INVITE_WEB_ORIGIN=configured;
    await app.close();await dispose();restore();
  }
});
