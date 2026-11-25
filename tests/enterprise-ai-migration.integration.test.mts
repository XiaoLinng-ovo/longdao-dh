import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir,readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

test('enterprise AI migration preserves secrets, flags, explicit bindings and paid checkpoints',{skip:!process.env.DATABASE_URL,timeout:90000},async()=>{
 const admin=new pg.Client({connectionString:process.env.DATABASE_URL}),name='enterprise_ai_migration_'+randomUUID().replaceAll('-','');await admin.connect();await admin.query('CREATE DATABASE "'+name+'"');
 const url=new URL(process.env.DATABASE_URL!);url.pathname='/'+name;const db=new pg.Client({connectionString:url.toString(),options:'-c search_path=commerce,public'});
 try{
  await db.connect();const directory=new URL('../apps/server/migrations/postgres/',import.meta.url),files=(await readdir(directory)).filter(f=>f.endsWith('.sql')).sort();
  for(const file of files.filter(f=>f<'0089'))await db.query(await readFile(new URL(file,directory),'utf8'));
  const bound=randomUUID(),keyOnly=randomUUID(),empty=randomUUID(),workspace=randomUUID(),task=randomUUID();
  const secret={ciphertext:'encrypted-fixture',iv:'fixture-iv',authTag:'fixture-tag'};
  for(const id of [bound,keyOnly,empty])await db.query("INSERT INTO organizations(id,name) VALUES($1,'Migration fixture')",[id]);
  await db.query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Migration workspace')",[workspace,bound]);
  const bindings={storyboard:'shared-chat',transcript_proofread:'shared-chat',video_generation:'old-video'};
  await db.query('INSERT INTO enterprise_ai_settings(organization_id,secret,key_suffix,bindings,enabled,revision) VALUES($1,$2,$3,$4,false,7),($5,$2,$3,$6,true,3),($7,NULL,$8,$6,true,1)',[bound,JSON.stringify(secret),'1234',JSON.stringify(bindings),keyOnly,'{}',empty,'']);
  await db.query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key) VALUES($1,$2,'product-video','running',$3)",[task,workspace,randomUUID()]);
  await db.query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,provider_config_fingerprint) VALUES($1,$2,0,0,$3,$4,$5)',[workspace,task,'fixture-plan','paid-job','original-fingerprint']);
  const old=(await db.query('SELECT * FROM enterprise_ai_settings ORDER BY organization_id')).rows;
  for(const file of files.filter(f=>f>='0089'))await db.query(await readFile(new URL(file,directory),'utf8'));
  assert.deepEqual((await db.query('SELECT * FROM enterprise_ai_settings ORDER BY organization_id')).rows,old);
  const configs=(await db.query('SELECT * FROM enterprise_ai_configs ORDER BY model')).rows;
  assert.equal(configs.filter(c=>c.organization_id===bound).length,2);
  assert.equal(configs.filter(c=>c.organization_id===empty).length,0);
  for(const c of configs){assert.deepEqual(c.secret,secret);assert.equal(c.key_suffix,'1234');assert.equal(c.runtime_revision,1);assert.equal(c.legacy_source_id,c.organization_id);}
  const draft=configs.find(c=>c.organization_id===keyOnly)!;assert.equal(draft.name,'原企业配置');assert.equal(draft.model,'');
  const assigned=(await db.query('SELECT b.*,c.model FROM enterprise_ai_bindings b JOIN enterprise_ai_configs c ON c.id=b.config_id')).rows;
  assert.equal(assigned.length,3);assert.ok(assigned.every(b=>b.organization_id===bound&&b.revision===1));
  assert.equal(assigned.find(b=>b.capability==='storyboard')!.config_id,assigned.find(b=>b.capability==='transcript_proofread')!.config_id);
  for(const b of assigned)assert.equal(b.model,bindings[b.capability as keyof typeof bindings]);
  const pinned=(await db.query('SELECT enterprise_config_id,enterprise_config_revision,provider_config_fingerprint FROM fission_original_shots')).rows[0];
  assert.equal(pinned.enterprise_config_id,assigned.find(b=>b.capability==='video_generation')!.config_id);assert.equal(pinned.enterprise_config_revision,1);assert.equal(pinned.provider_config_fingerprint,'original-fingerprint');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM enterprise_ai_config_versions')).rows[0].n,3);
 }finally{await db.end();await admin.query('DROP DATABASE "'+name+'"');await admin.end();}
});

test('image optimization migration retires chat bindings without deleting configs, credentials or history',{skip:!process.env.DATABASE_URL,timeout:90000},async()=>{
 const admin=new pg.Client({connectionString:process.env.DATABASE_URL}),name='image_optimization_migration_'+randomUUID().replaceAll('-','');await admin.connect();await admin.query('CREATE DATABASE "'+name+'"');
 const url=new URL(process.env.DATABASE_URL!);url.pathname='/'+name;const db=new pg.Client({connectionString:url.toString(),options:'-c search_path=commerce,public'});
 try{
  await db.connect();const directory=new URL('../apps/server/migrations/postgres/',import.meta.url),files=(await readdir(directory)).filter(f=>f.endsWith('.sql')).sort();
  for(const file of files.filter(f=>f<'0091'))await db.query(await readFile(new URL(file,directory),'utf8'));
  const organization=randomUUID(),workspace=randomUUID(),user=randomUUID(),config=randomUUID(),conversation=randomUUID();
  await db.query("INSERT INTO organizations(id,name) VALUES($1,'Image migration fixture')",[organization]);
  await db.query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Image migration workspace')",[workspace,organization]);
  await db.query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Image migration user')",[user,user+'@fixture.invalid']);
  const secret={ciphertext:'preserved-encrypted-key',iv:'fixture',authTag:'fixture'};
  await db.query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Shared config','image-model',$3)",[config,organization,secret]);
  await db.query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'reference_image_chat',$2),($1,'reference_image_edit',$2)",[organization,config]);
  await db.query("INSERT INTO enterprise_ai_settings(organization_id,bindings,revision) VALUES($1,$2,7)",[organization,{reference_image_chat:'image-model',reference_image_edit:'image-model'}]);
  await db.query("INSERT INTO enterprise_model_catalog(model,capabilities) VALUES('image-model',ARRAY['reference_image_chat','reference_image_edit'])");
  await db.query("INSERT INTO platform_ai_capabilities(capability) VALUES('reference_image_chat'),('reference_image_edit') ON CONFLICT DO NOTHING");
  const history=[{id:randomUUID(),role:'assistant',text:'Historical advice'}];
  await db.query('INSERT INTO reference_image_conversations(id,workspace_id,user_id,messages) VALUES($1,$2,$3,$4)',[conversation,workspace,user,JSON.stringify(history)]);
  await db.query("INSERT INTO reference_image_requests(conversation_id,request_id,fingerprint,action,status,result) VALUES($1,$2,'legacy','chat','completed',$3)",[conversation,randomUUID(),{id:conversation,messages:history}]);
  const before=(await db.query('SELECT * FROM enterprise_ai_configs WHERE id=$1',[config])).rows[0];
  const migration=await readFile(new URL('0091_reference_image_optimization_only.sql',directory),'utf8');
  await db.query(migration);await db.query(migration);
  assert.deepEqual((await db.query('SELECT * FROM enterprise_ai_configs WHERE id=$1',[config])).rows[0],before);
  assert.deepEqual((await db.query('SELECT capability,config_id FROM enterprise_ai_bindings WHERE organization_id=$1',[organization])).rows,[{capability:'reference_image_edit',config_id:config}]);
  assert.deepEqual((await db.query('SELECT bindings,revision FROM enterprise_ai_settings WHERE organization_id=$1',[organization])).rows[0],{bindings:{reference_image_edit:'image-model'},revision:8});
  assert.deepEqual((await db.query("SELECT capabilities FROM enterprise_model_catalog WHERE model='image-model'")).rows[0].capabilities,['reference_image_edit']);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM platform_ai_capabilities WHERE capability='reference_image_chat'")).rows[0].n,0);
  assert.deepEqual((await db.query('SELECT messages FROM reference_image_conversations WHERE id=$1',[conversation])).rows[0].messages,history);
  assert.equal((await db.query('SELECT action FROM reference_image_requests WHERE conversation_id=$1',[conversation])).rows[0].action,'chat');
  await assert.rejects(db.query("INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,'reference_image_chat',$2)",[organization,config]),{code:'23514'});
 }finally{await db.end();await admin.query('DROP DATABASE "'+name+'"');await admin.end();}
});
