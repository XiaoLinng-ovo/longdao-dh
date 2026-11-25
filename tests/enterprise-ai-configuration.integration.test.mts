import assert from 'node:assert/strict';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { requireEnterpriseCapability,historicalEnterpriseConfig } from '../apps/server/src/infrastructure/ai-providers/enterprise-config.ts';
import { getConfiguredAiProvider } from '../apps/server/src/infrastructure/ai-providers/configured-provider.ts';
import { videoConfig } from '../apps/server/src/modules/fission-original.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('enterprise named AI configs, isolated credentials and independent binding revisions',{skip:!process.env.DATABASE_URL,timeout:90000},async t=>{
 const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
 const organization=randomUUID(),workspace=randomUUID(),admin=randomUUID(),employee=randomUUID(),otherOrg=randomUUID(),otherWorkspace=randomUUID(),other=randomUUID();
 const originalFetch=globalThis.fetch,calls:Array<{url:string;key:string;body:unknown}>=[];let upstreamStatus=200,token='',a='',b='',same='';
 globalThis.fetch=async(input,init)=>{calls.push({url:String(input),key:new Headers(init?.headers).get('Authorization')??'',body:init?.body?JSON.parse(String(init.body)):null});return new Response(JSON.stringify(String(input).endsWith('/models')?{data:[{id:'unknown-chat'},{id:'unknown-video'},{id:'unknown-chat'}]}:{choices:[{message:{content:'OK'}}]}),{status:upstreamStatus,headers:{'content-type':'application/json'}});};
 const call=async(method:any,url:string,payload?:unknown,status=200,code?:string)=>{const response=await app.inject({method,url,headers:{authorization:'Bearer '+token},...(payload===undefined?{}:{payload})});assert.equal(response.statusCode,status,response.body);const body=response.json();if(code)assert.equal(body.error?.code,code,response.body);assert.doesNotMatch(response.body,/key-alpha-secret|key-beta-secret|changed-key-secret|ciphertext|authTag/);return body.data;};
 const view=()=>call('GET','/api/v1/enterprise/ai');
 const create=async(name:string,model:string,key:string)=>{const data=await call('POST','/api/v1/enterprise/ai/configs',{name,model,apiKey:key,enabled:true});return data.configs.find((c:any)=>c.name===name).id as string;};
 const bind=async(capability:string,id:string|null,expectedRevision=0)=>{const data=await view(),c=data.configs.find((c:any)=>c.id===id);return call('PUT','/api/v1/enterprise/ai/bindings/'+capability,{configId:id,expectedRevision,...(c?{expectedConfigRevision:c.revision}:{})});};
 try {
  for(const [org,w,u] of [[organization,workspace,admin],[otherOrg,otherWorkspace,other]]){await query("INSERT INTO organizations(id,name) VALUES($1,'AI fixtures')",[org]);await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'AI workspace')",[w,org]);await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[u,u+'@fixture.invalid','AI admin']);await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[u,w]);}
  await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[employee,employee+'@fixture.invalid','Employee']);await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[employee,workspace]);
  const adminToken=(await createSession(admin,workspace)).token,employeeToken=(await createSession(employee,workspace)).token,otherToken=(await createSession(other,otherWorkspace)).token;token=adminToken;
  await t.test('empty catalog returns all upstream models, manual aliases save without implicit assignments',async()=>{
   const detected=await call('POST','/api/v1/enterprise/ai/models',{apiKey:'key-alpha-secret'});assert.equal(detected.items.length,2);assert.equal(calls.at(-1)?.url,'https://ai.longdaoec.com/v1/models');assert.deepEqual((await view()).configs,[]);
   a=await create('GPT 脚本','manual-alias','key-alpha-secret');b=await create('视频','unknown-video','key-beta-secret');same=await create('相同密钥其他模型','second-model','key-alpha-secret');
   const state=await view();assert.equal(state.configs.length,3);assert.ok(state.capabilities.every((c:any)=>c.configId===null));assert.equal(state.revision,0);assert.equal(state.capabilities.length,5);assert.ok(!state.capabilities.some((c:any)=>c.capability==='reference_image_chat'));
   const before=calls.length;await call('PUT','/api/v1/enterprise/ai/bindings/reference_image_chat',{configId:a,expectedRevision:0,expectedConfigRevision:1},400);assert.equal(calls.length,before);
   await call('POST','/api/v1/enterprise/ai/configs',{name:'GPT 脚本',model:'x',apiKey:'key-alpha-secret',enabled:true},409,'AI_CONFIG_NAME_EXISTS');
   await call('PUT','/api/v1/enterprise/ai',{expectedRevision:0,enabled:true});
  });
  await t.test('purpose revisions do not conflict across purposes and runtime uses distinct credentials',async()=>{
   await bind('storyboard',a);await bind('video_generation',b);await bind('transcript_proofread',same);
   const chat=await requireEnterpriseCapability(workspace,'storyboard'),video=await requireEnterpriseCapability(workspace,'video_generation'),proof=await requireEnterpriseCapability(workspace,'transcript_proofread');
   assert.equal(chat.apiKey,'key-alpha-secret');assert.equal(video.apiKey,'key-beta-secret');assert.equal(chat.model,'manual-alias');assert.equal(proof.apiKey,chat.apiKey);assert.equal(proof.model,'second-model');assert.equal(chat.identity.sourceConfigId,a);
   await call('PUT','/api/v1/enterprise/ai/bindings/storyboard',{configId:b,expectedRevision:0,expectedConfigRevision:1},409,'AI_BINDING_CHANGED');
   assert.equal((await view()).capabilities.find((c:any)=>c.capability==='storyboard').status,'pending');
  });
  await t.test('remaining image and analysis purposes resolve only their explicit selection without fallback',async()=>{
   for(const [purpose,id,key,model] of [['video_analysis',a,'key-alpha-secret','manual-alias'],['reference_image_edit',b,'key-beta-secret','unknown-video']] as const){
    await bind(purpose,id);const selected=await requireEnterpriseCapability(workspace,purpose);assert.equal(selected.identity.sourceConfigId,id);assert.equal(selected.apiKey,key);assert.equal(selected.model,model);
    await bind(purpose,null,1);await assert.rejects(requireEnterpriseCapability(workspace,purpose),{code:'ENTERPRISE_AI_NOT_CONFIGURED'});
   }
  });
  await t.test('rename preserves key, runtime revision and already prepared provider',async()=>{
   const provider=await getConfiguredAiProvider(workspace),before=await requireEnterpriseCapability(workspace,'storyboard');
   await call('PUT','/api/v1/enterprise/ai/configs/'+a,{expectedRevision:1,name:'脚本改名',model:'manual-alias',enabled:true});
   const after=await requireEnterpriseCapability(workspace,'storyboard');assert.equal(after.apiKey,before.apiKey);assert.equal(after.identity.sourceRevision,before.identity.sourceRevision);assert.equal(after.identity.sourceName,'脚本改名');assert.equal((await getConfiguredAiProvider(workspace))?.cacheFingerprint,provider?.cacheFingerprint);
   await call('PUT','/api/v1/enterprise/ai/configs/'+a,{expectedRevision:1,name:'stale',model:'manual-alias',enabled:true},409,'AI_CONFIG_CHANGED');
  });
  await t.test('key edits require confirmation, unrelated config edits do not alter other purposes',async()=>{
   const revision=(await requireEnterpriseCapability(workspace,'storyboard')).identity.sourceRevision;
   await call('PUT','/api/v1/enterprise/ai/configs/'+b,{expectedRevision:1,name:'视频',model:'unknown-video',apiKey:'changed-key-secret',enabled:true},409,'AI_CHANGE_CONFIRMATION_REQUIRED');
   const pinned=await videoConfig(workspace);
   await call('PUT','/api/v1/enterprise/ai/configs/'+b,{expectedRevision:1,name:'视频',model:'unknown-video',apiKey:'changed-key-secret',enabled:true,confirmAffected:true});
   assert.equal((await requireEnterpriseCapability(workspace,'storyboard')).identity.sourceRevision,revision);
   assert.equal((await requireEnterpriseCapability(workspace,'video_generation')).apiKey,'changed-key-secret');
   assert.equal((await historicalEnterpriseConfig(workspace,b,1)).apiKey,'key-beta-secret');await pinned.beforeRequest('poll');await assert.rejects(pinned.beforeRequest('submit'),{code:'AI_CONFIG_CHANGED'});
  });
  await t.test('saved-key detection never changes editable revision or marks capability as validated',async()=>{
   const before=(await view()).configs.find((c:any)=>c.id===a);await call('POST','/api/v1/enterprise/ai/models',{configId:a,expectedRevision:before.revision});assert.equal(calls.at(-1)?.key,'Bearer key-alpha-secret');
   const after=(await view()).configs.find((c:any)=>c.id===a);assert.equal(after.revision,before.revision);assert.ok(after.lastDetectedAt);assert.deepEqual(after.validations,{});
   upstreamStatus=401;await call('POST','/api/v1/enterprise/ai/models',{configId:a,expectedRevision:before.revision},502,'AI_MODEL_TEST_AUTH_FAILED');upstreamStatus=200;
  });
  await t.test('known incompatible and disabled models fail, unknown models remain selectable',async()=>{
   await query("INSERT INTO enterprise_model_catalog(model,capabilities,enabled) VALUES('manual-alias',ARRAY['storyboard'],true)");
   const data=await view(),c=data.configs.find((c:any)=>c.id===a);await call('PUT','/api/v1/enterprise/ai/bindings/reference_image_edit',{configId:a,expectedRevision:data.capabilities.find((b:any)=>b.capability==='reference_image_edit').revision,expectedConfigRevision:c.revision},409,'MODEL_CAPABILITY_INVALID');
   await query("UPDATE enterprise_model_catalog SET enabled=false WHERE model='manual-alias'");await assert.rejects(requireEnterpriseCapability(workspace,'storyboard'),{code:'MODEL_CAPABILITY_INVALID'});await query("DELETE FROM enterprise_model_catalog WHERE model='manual-alias'");
  });
  await t.test('explicit paid validation uses selected key/model, never validates media without a real task',async()=>{
   const c=(await view()).configs.find((c:any)=>c.id===a);await call('POST','/api/v1/enterprise/ai/configs/'+a+'/validate',{expectedRevision:c.revision,capability:'storyboard',confirmCost:true});assert.equal(calls.at(-1)?.key,'Bearer key-alpha-secret');assert.equal((calls.at(-1)?.body as any).model,'manual-alias');assert.equal((await view()).capabilities.find((b:any)=>b.capability==='storyboard').status,'validated');
   await call('POST','/api/v1/enterprise/ai/configs/'+a+'/validate',{expectedRevision:c.revision,capability:'video_analysis',confirmCost:true});
   const imageUrl=(calls.at(-1)?.body as any).messages[0].content[1].image_url.url;const decoded=await sharp(Buffer.from(imageUrl.split(',')[1],'base64')).raw().toBuffer({resolveWithObject:true});assert.equal(decoded.info.width,32);assert.equal(decoded.info.height,32);assert.equal(decoded.data[0],255);
   await call('POST','/api/v1/enterprise/ai/configs/'+b+'/validate',{expectedRevision:2,capability:'video_generation',confirmCost:true},409,'AI_VALIDATION_REQUIRES_TASK');
  });
  await t.test('fixed endpoint rejects overrides before contacting upstream',async()=>{
   const n=calls.length;await call('POST','/api/v1/enterprise/ai/models',{apiKey:'key-alpha-secret',baseUrl:'https://other.invalid'},400,'ENTERPRISE_AI_ORIGIN_FIXED');assert.equal(calls.length,n);
  });
  await t.test('failed validations remain retryable and key edits invalidate old results',async()=>{
   let c=(await view()).configs.find((c:any)=>c.id===a);upstreamStatus=401;
   await call('POST','/api/v1/enterprise/ai/configs/'+a+'/validate',{expectedRevision:c.revision,capability:'storyboard',confirmCost:true},502,'AI_CAPABILITY_VALIDATION_FAILED');upstreamStatus=200;
   const failed=(await view()).capabilities.find((x:any)=>x.capability==='storyboard');assert.equal(failed.status,'failed');assert.equal(failed.ready,true);
   await call('POST','/api/v1/enterprise/ai/configs/'+a+'/validate',{expectedRevision:c.revision,capability:'storyboard',confirmCost:true});
   await call('PUT','/api/v1/enterprise/ai/configs/'+a,{expectedRevision:c.revision,name:c.name,model:c.model,apiKey:'key-alpha-secret',enabled:true,confirmAffected:true});
   c=(await view()).configs.find((c:any)=>c.id===a);assert.deepEqual(c.validations,{});assert.equal((await view()).capabilities.find((x:any)=>x.capability==='storyboard').status,'pending');
  });
  await t.test('resumed paid shots keep the old key and cannot submit after selection changes',async()=>{
   const taskId=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key) VALUES($1,$2,'product-video','running',$3)",[taskId,workspace,randomUUID()]);
   await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,provider_config_fingerprint,enterprise_config_id,enterprise_config_revision) VALUES($1,$2,0,0,$3,$4,$5,$6,1)',[workspace,taskId,'fixture-plan','paid-job','fixture-fingerprint',b]);
   const resumed=await videoConfig(workspace,undefined,taskId);assert.equal(resumed.apiKey,'key-beta-secret');await resumed.beforeRequest('poll');await resumed.beforeRequest('download');await assert.rejects(resumed.beforeRequest('submit'),{code:'AI_CONFIG_CHANGED'});
   let c=(await view()).configs.find((c:any)=>c.id===b);await call('PUT','/api/v1/enterprise/ai/configs/'+b,{expectedRevision:c.revision,name:c.name,model:c.model,enabled:false,confirmAffected:true});
   await assert.rejects(resumed.beforeRequest('poll'),{code:'AI_CONFIG_REVOKED'});await assert.rejects(videoConfig(workspace,undefined,taskId),{code:'AI_CONFIG_REVOKED'});
   c=(await view()).configs.find((c:any)=>c.id===b);await call('PUT','/api/v1/enterprise/ai/configs/'+b,{expectedRevision:c.revision,name:c.name,model:c.model,enabled:true,confirmAffected:true});
   const s=await view();await call('PUT','/api/v1/enterprise/ai',{expectedRevision:s.revision,enabled:false,confirmAffected:true});await assert.rejects(resumed.beforeRequest('download'),{code:'AI_CONFIG_REVOKED'});
   await call('PUT','/api/v1/enterprise/ai',{expectedRevision:s.revision+1,enabled:true});
  });
  await t.test('historical failure notices follow video runtime changes but not config renames',async()=>{
   const taskId=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,error_code) VALUES($1,$2,'product-video','failed',$3,'VIDEO_PROVIDER_HTTP_ERROR')",[taskId,workspace,randomUUID()]);
   const detail=()=>call('GET','/api/v1/generation-tasks/'+taskId);assert.equal((await detail()).videoConfigurationUpdated,false);
   let c=(await view()).configs.find((c:any)=>c.id===b);await call('PUT','/api/v1/enterprise/ai/configs/'+b,{expectedRevision:c.revision,name:'视频改名',model:c.model,enabled:true});assert.equal((await detail()).videoConfigurationUpdated,false);
   c=(await view()).configs.find((c:any)=>c.id===b);await call('PUT','/api/v1/enterprise/ai/configs/'+b,{expectedRevision:c.revision,name:c.name,model:c.model,apiKey:'changed-key-secret',enabled:true,confirmAffected:true});assert.equal((await detail()).videoConfigurationUpdated,true);
  });
  await t.test('bound deletion is blocked; unbinding and soft deletion revoke historical use',async()=>{
   const currentRevision=(await view()).configs.find((c:any)=>c.id===b).revision;await call('DELETE','/api/v1/enterprise/ai/configs/'+b,{expectedRevision:currentRevision,confirmAffected:true},409,'AI_CONFIG_IN_USE');await bind('video_generation',null,1);await call('DELETE','/api/v1/enterprise/ai/configs/'+b,{expectedRevision:currentRevision,confirmAffected:true});
   assert.ok((await query('SELECT deleted_at FROM enterprise_ai_configs WHERE id=$1',[b]))!.rows[0].deleted_at);await assert.rejects(historicalEnterpriseConfig(workspace,b,1),{code:'AI_CONFIG_REVOKED'});
  });
  await t.test('cross-tenant and employee access is denied without exposing or decrypting keys',async()=>{
   const count=calls.length;token=otherToken;await call('POST','/api/v1/enterprise/ai/models',{configId:a,expectedRevision:2},404,'AI_CONFIG_NOT_FOUND');await call('PUT','/api/v1/enterprise/ai/bindings/storyboard',{configId:a,expectedRevision:0,expectedConfigRevision:2},404);await assert.rejects(historicalEnterpriseConfig(otherWorkspace,a,1),{code:'AI_CONFIG_REVOKED'});
   token=employeeToken;await call('GET','/api/v1/enterprise/ai',undefined,403);await call('POST','/api/v1/enterprise/ai/models',{apiKey:'key-alpha-secret'},403);assert.equal(calls.length,count);token=adminToken;
   assert.doesNotMatch(JSON.stringify((await query('SELECT secret FROM enterprise_ai_configs'))?.rows),/key-alpha-secret|key-beta-secret/);
  });
 }finally{globalThis.fetch=originalFetch;await app.close();await dispose();}
});
