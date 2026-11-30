import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { authorizeReferenceVideo } from '../apps/server/src/modules/reference-video-settings.ts';

test('native-video diagnostics are read-only, actual-admin scoped and explain unusable authorizations',{skip:!process.env.DATABASE_URL,timeout:60000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp(),org=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),otherOrg=randomUUID(),other=randomUUID(),source=randomUUID();
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('Diagnostics must never call a provider');});
  try{
    for(const id of [org,otherOrg])await query("INSERT INTO organizations(id,name) VALUES($1,'Native diagnostic fixture')",[id]);
    for(const [id,organization]of [[workspace,org],[sibling,org],[other,otherOrg]])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,organization]);
    const session=async(role:string,scope=workspace,registered=false)=>{
      const id=randomUUID();await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@fixture.invalid']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,scope,role]);
      if(registered)await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[id]);
      return{id,token:(await createSession(id,scope)).token};
    };
    const admin=await session('tenant_admin'),platform=await session('platform_admin',workspace,true),forged=await session('platform_admin'),reader=await session('brand_operator'),siblingAdmin=await session('tenant_admin',sibling),otherAdmin=await session('tenant_admin',other);
    const endpoint='/api/v1/fission-pipeline/analysis-policy/native-video';
    const read=(token=admin.token,suffix='')=>app.inject({method:'GET',url:endpoint+suffix,headers:{authorization:'Bearer '+token}});
    const state=async(expected:string)=>{const result=await read();assert.equal(result.statusCode,200,result.body);assert.equal(result.headers['cache-control'],'private, no-store');const data=result.json().data;assert.equal(data.status,expected);return data;};
    await t.test('no enrollment, no scope selector, no write endpoint and no ordinary or forged admin access',async()=>{
      const initial=await state('not-configured');assert.equal(initial.revision,0);assert.equal(initial.enabled,false);assert.equal(initial.writeAvailable,true);
      assert.equal((await read(reader.token)).statusCode,403);assert.equal((await read(forged.token)).statusCode,401,'session layer rejects unregistered platform administrators');
      assert.equal((await read(platform.token)).statusCode,200);
      assert.equal((await read(admin.token,'?workspaceId='+other)).statusCode,400);
      assert.equal((await app.inject({method:'GET',url:endpoint})).statusCode,401);
      for(const method of ['PUT','POST'] as const)assert.equal((await app.inject({method,url:endpoint,headers:{authorization:'Bearer '+platform.token},payload:{enabled:true}})).statusCode,404);
      assert.equal((await query('SELECT count(*)::int AS n FROM reference_video_semantic_settings'))!.rows[0].n,0);
    });
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[org]);
    await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Private config name','private-model-name',$3::jsonb)",[source,org,JSON.stringify(encryptSecret('never-return-this-secret'))]);
    await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_analysis',$2)",[org,source]);
    await authorizeReferenceVideo({workspaceId:workspace,actorId:admin.id,sourceConfigId:source,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,expectedRevision:0,enabled:true,compatibilitySha256:'a'.repeat(64),outboundAuthorizationSha256:'b'.repeat(64),validUntil:new Date(Date.now()+3600000).toISOString()});
    await t.test('ready means current enrollment, not verified gateway quality or authentic proof',async()=>{
      const data=await state('ready');assert.equal(data.enabled,true);assert.equal(data.revision,1);assert.equal(data.evidenceRecorded,true);assert.equal(data.evidenceAuthenticityVerified,false);assert.equal(data.continuousMotionVerified,false);assert.equal(data.automaticEnrollment,false);
      const serialized=JSON.stringify(data);for(const privateValue of [source,'a'.repeat(64),'b'.repeat(64),'never-return-this-secret','private-model-name','Private config name'])assert.ok(!serialized.includes(privateValue));
      for(const token of [siblingAdmin.token,otherAdmin.token])assert.equal((await read(token)).json().data.status,'not-configured');
    });
    await t.test('configuration invalidation reasons match runtime refusal without changing settings',async()=>{
      await query('UPDATE enterprise_ai_configs SET runtime_revision=2 WHERE id=$1',[source]);await state('source-changed');
      await query('UPDATE enterprise_ai_configs SET runtime_revision=1 WHERE id=$1',[source]);
      await query('UPDATE enterprise_ai_bindings SET revision=2 WHERE organization_id=$1',[org]);await state('binding-changed');
      await query('UPDATE enterprise_ai_bindings SET revision=1 WHERE organization_id=$1',[org]);
      await query('UPDATE enterprise_ai_settings SET revision=2 WHERE organization_id=$1',[org]);await state('enterprise-changed');
      await query('UPDATE enterprise_ai_settings SET revision=1,enabled=false WHERE organization_id=$1',[org]);await state('enterprise-disabled');
      await query('UPDATE enterprise_ai_settings SET enabled=true WHERE organization_id=$1',[org]);
      await query('UPDATE enterprise_ai_configs SET enabled=false WHERE id=$1',[source]);await state('source-unavailable');
      await query('UPDATE enterprise_ai_configs SET enabled=true WHERE id=$1',[source]);
      await query("UPDATE reference_video_semantic_settings SET valid_until=now()-interval '1 second',revision=revision+1 WHERE workspace_id=$1",[workspace]);await state('expired');
      await query('UPDATE reference_video_semantic_settings SET enabled=false,revision=revision+1 WHERE workspace_id=$1',[workspace]);await state('disabled');
      assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE action='fission.reference-video.authorize'"))!.rows[0].n,1,'reads do not write authorization audits');
      assert.equal((await query('SELECT count(*)::int AS n FROM reference_model_requests'))!.rows[0].n,0);
      await query("UPDATE users SET lifecycle_status='closure_pending' WHERE id=$1",[admin.id]);assert.equal((await read()).statusCode,401);
    });
  }finally{await app.close();await dispose();}
});
