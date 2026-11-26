import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { hashPassword } from '../apps/server/src/infrastructure/password.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('invitation transfers suspend only empty, administered source enterprises', {skip:!process.env.DATABASE_URL,timeout:90000}, async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const password='Transfer-Fixture-123',passwordHash=await hashPassword(password);
  const targetOrganization=randomUUID(),targetWorkspace=randomUUID(),targetAdmin=randomUUID();
  let ip=1;
  async function call(path:string,payload:unknown,expected=200,headers:Record<string,string>={}) {
    const response=await app.inject({method:'POST',url:'/api/'+path,payload,headers,remoteAddress:'192.0.2.'+ip++});
    assert.equal(response.statusCode,expected,response.body);return response;
  }
  async function makeUser(label:string) {
    const id=randomUUID(),email=label+'@transfer.test';
    await query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)',[id,email,label,passwordHash]);
    return {id,email};
  }
  async function issue(workspaceId:string,email:string,actor:string) {
    const code=randomBytes(32).toString('base64url');
    const row=(await query(`INSERT INTO enterprise_invitations(workspace_id,email,role,token_hash,created_by)
      VALUES($1,$2,'brand_operator',$3,$4) RETURNING id`,[workspaceId,email,createHash('sha256').update(code).digest('hex'),actor]))!.rows[0];
    return {id:row.id as string,code};
  }
  async function source(label:string,role='tenant_admin',status='active') {
    const user=await makeUser(label),organizationId=randomUUID(),workspaceId=randomUUID(),secondWorkspaceId=randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[organizationId,label]);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$3,$4),($2,$3,$4)',[workspaceId,secondWorkspaceId,organizationId,label]);
    await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[user.id,workspaceId,role]);
    await query(`INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until)
      VALUES($1,$2,'all_features',now()+interval '30 days')`,[organizationId,role==='tenant_admin'?user.id:targetAdmin]);
    const token=(await createSession(user.id,workspaceId)).token;
    // Model an existing session becoming stale; disabled memberships cannot create new sessions.
    if(status!=='active') await query('UPDATE memberships SET status=$3 WHERE user_id=$1 AND workspace_id=$2',[user.id,workspaceId,status]);
    const invitation=await issue(targetWorkspace,user.email,targetAdmin);
    const pending=await issue(secondWorkspaceId,label+'-pending@transfer.test',user.id);
    const billing=(await query('SELECT * FROM billing_accounts WHERE organization_id=$1',[organizationId]))!.rows[0];
    return {...user,organizationId,workspaceId,secondWorkspaceId,token,invitation,pending,billing};
  }
  type Source=Awaited<ReturnType<typeof source>>;
  const transfer=(s:Source,extra:Record<string,unknown>={},expected=200,headers:Record<string,string>={})=>call('auth/enterprise/accept',{code:s.invitation.code,password,confirmTransfer:true,...extra},expected,headers);
  const orgStatus=async(s:Source)=>(await query('SELECT status FROM organizations WHERE id=$1',[s.organizationId]))!.rows[0].status;
  const preview=async(code:string)=>(await call('auth/enterprise/preview',{code})).json().data;
  const me=async(token:string)=>app.inject({method:'GET',url:'/api/auth/me',headers:{authorization:'Bearer '+token}});
  async function unchanged(s:Source) {
    assert.equal(await orgStatus(s),'active');
    assert.equal((await query('SELECT status FROM memberships WHERE user_id=$1 AND workspace_id=$2',[s.id,s.workspaceId]))!.rows[0].status,'active');
    assert.equal((await preview(s.invitation.code)).status,'pending');
    assert.equal((await preview(s.pending.code)).status,'pending');
    assert.equal((await me(s.token)).statusCode,200);
    assert.equal((await query('SELECT 1 FROM memberships WHERE user_id=$1 AND workspace_id=$2',[s.id,targetWorkspace]))!.rowCount,0);
    assert.equal((await query("SELECT 1 FROM audit_logs WHERE actor_user_id=$1 AND action='enterprise.invitation.suspend_empty'",[s.id]))!.rowCount,0);
  }
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Target enterprise')",[targetOrganization]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Target workspace')",[targetWorkspace,targetOrganization]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,'target-admin@transfer.test','Target admin')",[targetAdmin]);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[targetAdmin,targetWorkspace]);
    await t.test('sole admin and billing owner suspends source workspaces without deleting data or migrating billing',async()=>{
      const s=await source('sole-owner'),former=await makeUser('removed-former');
      await query("INSERT INTO memberships(user_id,workspace_id,role,status) VALUES($1,$2,'brand_operator','removed'),($3,$2,'tenant_admin','active')",[former.id,s.secondWorkspaceId,s.id]);
      const extraSession=(await createSession(s.id,s.secondWorkspaceId)).token;
      const result=await transfer(s,{},200,{authorization:'Bearer '+s.token});
      assert.equal(await orgStatus(s),'suspended');
      assert.deepEqual((await query('SELECT status FROM memberships WHERE user_id=$1 AND workspace_id IN ($2,$3)',[s.id,s.workspaceId,s.secondWorkspaceId]))!.rows,[{status:'removed'},{status:'removed'}]);
      assert.equal((await query('SELECT count(*)::int n FROM workspaces WHERE organization_id=$1',[s.organizationId]))!.rows[0].n,2);
      assert.deepEqual((await query('SELECT * FROM billing_accounts WHERE organization_id=$1',[s.organizationId]))!.rows[0],s.billing);
      assert.equal((await query('SELECT 1 FROM billing_accounts WHERE organization_id=$1',[targetOrganization]))!.rowCount,0);
      assert.equal((await preview(s.pending.code)).status,'revoked');
      assert.equal((await me(s.token)).statusCode,401);assert.equal((await me(extraSession)).statusCode,401);
      const newToken=result.cookies.find(cookie=>cookie.name==='ld_session')!.value;
      assert.equal((await me(newToken)).json().data.workspaceId,targetWorkspace);
      assert.equal((await query('SELECT status FROM organizations WHERE id=$1',[targetOrganization]))!.rows[0].status,'active');
      await transfer(s);
      assert.equal((await query("SELECT count(*)::int n FROM audit_logs WHERE actor_user_id=$1 AND action='enterprise.invitation.suspend_empty'",[s.id]))!.rows[0].n,1);
    });
    await t.test('confirmation, credentials, CSRF and a usable invitation are required before suspension',async()=>{
      const s=await source('guarded-owner');
      assert.equal((await transfer(s,{confirmTransfer:false},409)).json().error.code,'ENTERPRISE_TRANSFER_CONFIRMATION_REQUIRED');await unchanged(s);
      assert.equal((await transfer(s,{password:'wrong'},403)).json().error.code,'EXISTING_PASSWORD_REQUIRED');await unchanged(s);
      assert.equal((await transfer(s,{},403,{cookie:'ld_session='+s.token})).json().error.code,'CSRF_TOKEN_INVALID');await unchanged(s);
      await query("UPDATE enterprise_invitations SET expires_at=now()-interval '1 second' WHERE id=$1",[s.invitation.id]);
      await transfer(s,{},400);assert.equal(await orgStatus(s),'active');
      await query("UPDATE enterprise_invitations SET expires_at=now()+interval '1 day' WHERE id=$1",[s.invitation.id]);
      await unchanged(s);
    });
    await t.test('failure after suspension rolls back status, invites, memberships, sessions and audits',async()=>{
      const s=await source('rollback-owner');
      await query("ALTER TABLE audit_logs ADD CONSTRAINT fixture_empty_transfer_rollback CHECK (resource_id <> '"+s.invitation.id+"') NOT VALID");
      try {await transfer(s,{},500);await unchanged(s);}
      finally {await query('ALTER TABLE audit_logs DROP CONSTRAINT fixture_empty_transfer_rollback');}
      await transfer(s);assert.equal(await orgStatus(s),'suspended');
    });
    for(const memberState of ['active','disabled','suspended-account','other-workspace']) {
      await t.test('remaining '+memberState+' member requires handover instead of suspension',async()=>{
        const s=await source('with-'+memberState),other=await makeUser('other-'+memberState);
        await query('INSERT INTO memberships(user_id,workspace_id,role,status) VALUES($1,$2,$3,$4)',[other.id,memberState==='other-workspace'?s.secondWorkspaceId:s.workspaceId,'brand_operator',memberState==='disabled'?'disabled':'active']);
        if(memberState==='suspended-account') await query("INSERT INTO user_access_policies(user_id,status) VALUES($1,'suspended')",[other.id]);
        assert.equal((await transfer(s,{},409)).json().error.code,'LAST_ENTERPRISE_ADMIN');
        await unchanged(s);
      });
    }
    await t.test('billing owner hands over then transfers without suspending the surviving enterprise',async()=>{
      const s=await source('handover-owner'),other=await makeUser('handover-successor');
      const member=(await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin') RETURNING id",[other.id,s.workspaceId]))!.rows[0];
      assert.equal((await transfer(s,{},409)).json().error.code,'BILLING_OWNER_HANDOVER_REQUIRED');await unchanged(s);
      await call('v1/enterprise/handover',{memberId:member.id},200,{authorization:'Bearer '+s.token});
      await transfer(s);
      assert.equal(await orgStatus(s),'active');assert.equal((await preview(s.pending.code)).status,'pending');
      assert.equal((await query('SELECT owner_user_id FROM billing_accounts WHERE organization_id=$1',[s.organizationId]))!.rows[0].owner_user_id,other.id);
      assert.deepEqual((await query('SELECT status,role FROM memberships WHERE user_id=$1 AND workspace_id=$2',[other.id,s.workspaceId]))!.rows[0],{status:'active',role:'tenant_admin'});
    });
    for(const [role,status] of [['brand_operator','active'],['tenant_admin','disabled']]) {
      await t.test('a lone '+status+' '+role+' cannot suspend the source enterprise',async()=>{
        const s=await source('unauthorized-'+role,role,status);
        if(role==='tenant_admin') await query('UPDATE billing_accounts SET owner_user_id=$2 WHERE organization_id=$1',[s.organizationId,targetAdmin]);
        await transfer(s);assert.equal(await orgStatus(s),'active');assert.equal((await preview(s.pending.code)).status,'pending');
      });
    }
    await t.test('arrival racing with departure cannot leave a joined member in a suspended enterprise',async()=>{
      const s=await source('concurrent-owner'),arrival=await makeUser('concurrent-arrival');
      const incoming=await issue(s.workspaceId,arrival.email,s.id);
      const [outgoing,joined]=await Promise.all([
        app.inject({method:'POST',url:'/api/auth/enterprise/accept',payload:{code:s.invitation.code,password,confirmTransfer:true},remoteAddress:'198.51.100.1'}),
        app.inject({method:'POST',url:'/api/auth/enterprise/accept',payload:{code:incoming.code,password},remoteAddress:'198.51.100.2'}),
      ]);
      if(outgoing.statusCode===200) {
        assert.equal(joined.statusCode,400,joined.body);assert.equal(await orgStatus(s),'suspended');
        assert.equal((await preview(incoming.code)).status,'revoked');
        assert.equal((await query("SELECT 1 FROM memberships WHERE user_id=$1 AND workspace_id=$2 AND status='active'",[arrival.id,s.workspaceId]))!.rowCount,0);
      } else {
        assert.equal(outgoing.statusCode,409,outgoing.body);assert.equal(outgoing.json().error.code,'LAST_ENTERPRISE_ADMIN');
        assert.equal(joined.statusCode,200,joined.body);assert.equal(await orgStatus(s),'active');
        assert.equal((await preview(s.invitation.code)).status,'pending');
      }
    });
  } finally {await app.close();await dispose();}
});
