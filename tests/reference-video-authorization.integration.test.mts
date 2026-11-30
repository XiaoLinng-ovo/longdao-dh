import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {buildApp} from '../apps/server/src/app.ts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {createSession} from '../apps/server/src/infrastructure/session.ts';
import {encryptSecret} from '../apps/server/src/modules/settings/secrets.ts';
import {referencePipelineSnapshot} from '../apps/server/src/modules/reference-analysis-rollout.ts';

test('controlled native-video declarations require exact workspace, administrator, source and explicit evidence without provider calls',{skip:!process.env.DATABASE_URL,timeout:90000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp(),org=randomUUID(),otherOrg=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),other=randomUUID(),source=randomUUID(),foreign=randomUUID(),paid=randomUUID();
  let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;throw new Error('Authorization must never invoke a provider');});
  try{
    for(const id of [org,otherOrg])await query("INSERT INTO organizations(id,name) VALUES($1,'Authorization fixture')",[id]);
    for(const [id,organization]of [[workspace,org],[sibling,org],[other,otherOrg]])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,organization]);
    for(const [organization,id]of [[org,source],[otherOrg,foreign]]){
      await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[organization]);
      await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Fixture video','fixture-video-model',$3::jsonb)",[id,organization,JSON.stringify(encryptSecret('never-return-this-key'))]);
      await query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'video_analysis',$2)",[organization,id]);
    }
    const session=async(role:string,scope=workspace,registered=false)=>{
      const id=randomUUID();await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@fixture.invalid']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,scope,role]);
      if(registered)await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[id]);
      return{id,scope,token:(await createSession(id,scope)).token};
    };
    const admin=await session('tenant_admin'),platform=await session('platform_admin',workspace,true),forged=await session('platform_admin'),reader=await session('brand_operator'),siblingAdmin=await session('tenant_admin',sibling),otherAdmin=await session('tenant_admin',other);
    const endpoint='/api/v1/enterprise/ai/native-video-authorization';
    const headers=(user=admin)=>({authorization:'Bearer '+user.token,'x-expected-user-id':user.id,'x-expected-workspace-id':user.scope});
    const read=(user=admin,suffix='')=>app.inject({method:'GET',url:endpoint+suffix,headers:headers(user)});
    const write=(payload:unknown,user=admin,extra:Record<string,string>={},suffix='')=>app.inject({method:'PUT',url:endpoint+suffix,headers:{...headers(user),...extra},payload:payload as Record<string,unknown>});
    const body=(revision:number)=>({enabled:true,expectedRevision:revision,sourceConfigId:source,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,compatibilitySha256:'a'.repeat(64),outboundAuthorizationSha256:'b'.repeat(64),validUntil:new Date(Date.now()+3600000).toISOString(),acknowledged:true});
    const saved=async()=>(await query('SELECT to_jsonb(v) AS value FROM reference_video_semantic_settings v WHERE workspace_id=$1',[workspace]))!.rows[0]?.value;
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,provider_request_id,parameters,input_snapshot) VALUES($1,$2,'product-video','succeeded',$3,'historical-paid-request','{\"workflowVersion\":2}'::jsonb,'{\"frozen\":true}'::jsonb)",[paid,workspace,randomUUID()]);
    const history=(await query('SELECT to_jsonb(t) AS value FROM generation_tasks t WHERE id=$1',[paid]))!.rows[0].value;
    await t.test('reads do not enroll and never return credentials, ordinary or forged administrators cannot edit',async()=>{
      const response=await read();assert.equal(response.statusCode,200,response.body);assert.equal(response.headers['cache-control'],'private, no-store');
      const data=response.json().data;assert.equal(data.workspaceId,workspace);assert.equal(data.revision,0);assert.equal(data.authorization,null);assert.equal(data.selection.sourceConfigId,source);
      assert.equal(data.evidenceAuthenticityVerified,false);assert.equal(data.continuousMotionVerified,false);assert.equal(data.automaticEnrollment,false);
      assert.ok(!response.body.includes('never-return-this-key'));assert.equal((await read(platform)).statusCode,200);
      for(const user of [reader,forged]){assert.ok([401,403].includes((await read(user)).statusCode));assert.ok([401,403].includes((await write(body(0),user)).statusCode));}
      assert.equal((await app.inject({method:'GET',url:endpoint})).statusCode,401);
      assert.equal((await query('SELECT count(*)::int AS n FROM reference_video_semantic_settings'))!.rows[0].n,0);
    });
    await t.test('explicit identity, CSRF, no scope selectors and strict noncoerced fields protect saves',async()=>{
      assert.equal((await app.inject({method:'PUT',url:endpoint,headers:{authorization:'Bearer '+admin.token},payload:body(0)})).statusCode,409);
      assert.equal((await write(body(0),admin,{'x-expected-workspace-id':other})).statusCode,409);
      assert.equal((await write(body(0),admin,{'x-expected-user-id':reader.id})).statusCode,409);
      assert.equal((await read(admin,'?workspaceId='+other)).statusCode,400);
      assert.equal((await write(body(0),admin,{},'?organizationId='+otherOrg)).statusCode,400);
      assert.equal((await app.inject({method:'PUT',url:endpoint,headers:{cookie:'ld_session='+admin.token+'; ld_csrf=fixture', 'x-expected-user-id':admin.id,'x-expected-workspace-id':workspace},payload:body(0)})).statusCode,403);
      for(const mutate of [()=>null,()=>[],()=>({enabled:'true',expectedRevision:0}),()=>({enabled:false,expectedRevision:'0'}),()=>({...body(0),workspaceId:other}),()=>({...body(0),acknowledged:false}),()=>({...body(0),acknowledged:undefined}),()=>({...body(0),sourceRevision:'1'}),()=>({...body(0),compatibilitySha256:'invalid'}),()=>({...body(0),validUntil:'2026-12-01T12:00'}),()=>({enabled:false,expectedRevision:0,sourceConfigId:foreign})]){
        const response=await write(mutate());assert.equal(response.statusCode,400,response.body);
      }
      assert.equal((await write({...body(0),oversized:'x'.repeat(5000)})).statusCode,413);
      assert.equal(await saved(),undefined);
    });
    await t.test('foreign models and stale source revisions are rejected before registration',async()=>{
      for(const changes of [{sourceConfigId:foreign},{sourceRevision:2},{bindingRevision:2},{enterpriseRevision:2},{validUntil:new Date(Date.now()-1000).toISOString()}]){
        const response=await write({...body(0),...changes});assert.equal(response.statusCode,409,response.body);
      }
      assert.equal(await saved(),undefined);assert.equal(calls,0);
    });
    await t.test('explicit registration affects only this workspace and never edits history or enables rollout',async()=>{
      const response=await write(body(0));assert.equal(response.statusCode,200,response.body);assert.equal(response.json().data.revision,1);
      const state=(await read()).json().data;assert.equal(state.authorization.enabled,true);assert.equal(state.authorization.sourceConfigId,source);
      for(const user of [siblingAdmin,otherAdmin])assert.equal((await read(user)).json().data.authorization,null);
      assert.equal((await read(otherAdmin)).json().data.selection.sourceConfigId,foreign);
      assert.deepEqual(await referencePipelineSnapshot(workspace,'new-unenrolled-task'),{});
      assert.equal((await query('SELECT count(*)::int AS n FROM reference_analysis_rollouts WHERE workspace_id=$1',[workspace]))!.rows[0].n,0);
      const before=await saved();assert.equal((await write(body(0))).statusCode,409);assert.deepEqual(await saved(),before);
      assert.deepEqual((await query('SELECT to_jsonb(t) AS value FROM generation_tasks t WHERE id=$1',[paid]))!.rows[0].value,history);
    });
    await t.test('concurrent administrators cannot overwrite the same revision twice',async()=>{
      const results=await Promise.all([write(body(1)),write(body(1),platform)]);
      assert.deepEqual(results.map(result=>result.statusCode).sort(),[200,409]);assert.equal((await saved()).revision,2);
      assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE workspace_id=$1 AND action='fission.reference-video.authorize'",[workspace]))!.rows[0].n,2);
    });
    await t.test('invalidated sources can be disabled without replacing their frozen evidence',async()=>{
      await query('UPDATE enterprise_ai_configs SET runtime_revision=2,enabled=false WHERE id=$1',[source]);
      const before=await saved(),view=(await read()).json().data;assert.equal(view.selection,null);assert.equal(view.authorization.sourceRevision,1);
      assert.equal((await write(body(2))).statusCode,409);
      const response=await write({enabled:false,expectedRevision:2});assert.equal(response.statusCode,200,response.body);
      const after=await saved();assert.equal(after.enabled,false);assert.equal(after.revision,3);
      for(const key of ['workspace_id','organization_id','source_config_id','source_revision','binding_revision','enterprise_revision','compatibility_sha256','outbound_authorization_sha256','valid_until','created_at'])assert.deepEqual(after[key],before[key]);
      assert.equal((await write({enabled:false,expectedRevision:2})).statusCode,409);
      assert.equal((await write({enabled:false,expectedRevision:0},otherAdmin)).statusCode,409);
    });
    await t.test('revoked membership, platform access and closing accounts cannot change authorization',async()=>{
      const before=await saved();
      await query("UPDATE memberships SET status='disabled' WHERE user_id=$1 AND workspace_id=$2",[admin.id,workspace]);
      assert.ok([401,403].includes((await write({enabled:false,expectedRevision:3})).statusCode));
      await query("UPDATE memberships SET status='active' WHERE user_id=$1 AND workspace_id=$2",[admin.id,workspace]);
      await query('INSERT INTO user_access_policies(user_id,can_use_platform) VALUES($1,false)',[admin.id]);
      assert.equal((await write({enabled:false,expectedRevision:3})).statusCode,401);
      await query('UPDATE user_access_policies SET can_use_platform=true WHERE user_id=$1',[admin.id]);
      await query("UPDATE users SET lifecycle_status='closure_pending' WHERE id=$1",[admin.id]);
      assert.equal((await write({enabled:false,expectedRevision:3})).statusCode,401);assert.deepEqual(await saved(),before);
    });
    assert.equal(calls,0);assert.equal((await query('SELECT count(*)::int AS n FROM reference_model_requests'))!.rows[0].n,0);
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
    assert.deepEqual((await query('SELECT to_jsonb(t) AS value FROM generation_tasks t WHERE id=$1',[paid]))!.rows[0].value,history);
  }finally{await app.close();await dispose();}
});
