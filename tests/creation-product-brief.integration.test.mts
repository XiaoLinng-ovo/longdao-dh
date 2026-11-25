import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {buildApp} from '../apps/server/src/app.ts';
import {query,withTransaction} from '../apps/server/src/infrastructure/postgres.ts';
import {captureGenerationInput} from '../apps/server/src/modules/generation-input-snapshot.ts';
import {createSession} from '../apps/server/src/infrastructure/session.ts';
import {taskProductBrief} from '../apps/server/src/modules/creation-product-brief.ts';
import {billingTestDatabase} from './billing-test-database.mts';

test('product briefs belong to a creation, not its catalog path or enterprise peers',{skip:!process.env.DATABASE_URL,timeout:60000},async()=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='error';
  const org=randomUUID(),foreignOrg=randomUUID(),workspace=randomUUID(),outside=randomUUID(),owner=randomUUID(),peer=randomUUID(),admin=randomUUID(),foreign=randomUUID(),product=randomUUID(),source=randomUUID(),picture=randomUUID();
  const tokens=new Map<string,string>();
  const call=async(user:string,method:'GET'|'POST'|'PUT'|'PATCH',path:string,payload?:unknown,status=200)=>{
    const response=await app.inject({method,url:'/api/v1/'+path,headers:{authorization:'Bearer '+tokens.get(user)},...(payload===undefined?{}:{payload})});
    assert.equal(response.statusCode,status,response.body);return response.json().data;
  };
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Brief isolation fixture')",[org]);
    await query("INSERT INTO organizations(id,name) VALUES($1,'Foreign brief fixture')",[foreignOrg]);
    for(const id of [workspace,outside])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Brief fixture')",[id,id===outside?foreignOrg:org]);
    for(const id of [owner,peer,admin,foreign]){
      await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Brief operator')",[id,id+'@test.invalid']);
      const ws=id===foreign?outside:workspace;
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,ws,id===admin?'tenant_admin':'brand_operator']);
      tokens.set(id,(await createSession(id,ws)).token);
    }
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,owner]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[foreignOrg,foreign]);
    const legacy={name:'OLD_PRIVATE_NAME',appearance:'OLD_PRIVATE_APPEARANCE',facts:['OLD_PRIVATE_FACT'],prohibitedClaims:'OLD_PRIVATE_RULE',imageAssetIds:[],revision:'old-shared-revision'};
    await query("INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,'Catalog title',$3::jsonb)",[product,workspace,JSON.stringify({fissionProductBrief:legacy})]);
    await query("INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,metadata) VALUES($1,$2,$3,'Reference','pending',$4::jsonb)",[source,workspace,product,JSON.stringify({downloadStatus:'link_only',sourceUrl:'https://example.invalid/reference.mp4'})]);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','reference.png','image','image/png',100,'ready')",[picture,workspace]);
    const entry=()=>({sourceIds:[source],requestKey:randomUUID()});
    const first=await call(owner,'POST','fission-batches',entry()),item=first.items[0],path='fission-batches/'+first.id+'/items/'+item.id+'/product-brief';
    const empty=await call(owner,'GET',path);
    assert.equal(empty.name,'Catalog title');assert.deepEqual(empty.facts,[]);assert.deepEqual(empty.imageAssetIds,[]);assert.equal(empty.revision,undefined);
    assert.ok(!JSON.stringify(first).includes('OLD_PRIVATE'));
    const legacyPath='fission-pipeline/products/'+product;
    for(const user of [owner,peer,admin]){
      const publicBrief=await call(user,'GET',legacyPath);
      assert.deepEqual(publicBrief.facts,[]);assert.ok(!JSON.stringify(publicBrief).includes('OLD_PRIVATE'));
      await call(user,'PUT',legacyPath,{name:'Must not write shared metadata'},409);
      await call(user,'PUT',legacyPath+'/images',{imageAssetIds:[picture]},409);
      const prepared=await app.inject({method:'POST',url:'/api/v1/'+legacyPath+'/main-image/reference',headers:{authorization:'Bearer '+tokens.get(user)},payload:{expectedVersion:'0'.repeat(64)}});
      assert.equal(prepared.statusCode,409,prepared.body);
      assert.equal(prepared.json().error.code,'PRODUCT_MAIN_IMAGE_CHANGED','image preparation must reach its own version guard, not the legacy brief-write guard');
    }
    const input={name:'OWNER_PRIVATE_NAME',appearance:'White cup',facts:['OWNER_PRIVATE_FACT'],prohibitedClaims:'Do not invent claims',imageAssetIds:[picture],expectedRevision:null};
    const saved=await call(owner,'PUT',path,input);assert.ok(saved.revision);
    await call(peer,'POST','generation-tasks',{type:'storyboard',productId:product,videoId:source,idempotencyKey:randomUUID(),parameters:{renderMode:'ai-original'}},409);
    await call(owner,'PUT',path,{...input,expectedRevision:saved.revision,facts:[]},400);
    await call(owner,'PUT',path,input,409);
    const original=(await query('SELECT metadata FROM products WHERE id=$1',[product]))!.rows[0].metadata;
    assert.deepEqual(original.fissionProductBrief,legacy,'saving a task cannot mutate shared catalog data');
    for(const user of [peer,admin,foreign]){
      await call(user,'GET',path,undefined,404);await call(user,'PUT',path,{...input,expectedRevision:saved.revision},404);
    }
    const second=await call(owner,'POST','fission-batches',entry()),peers=await call(peer,'POST','fission-batches',entry());
    for(const batch of [second,peers]){assert.notEqual(batch.id,first.id);assert.deepEqual(batch.items[0].draft.productBrief.facts,[]);}
    const secondPath='fission-batches/'+second.id+'/items/'+second.items[0].id+'/product-brief';
    const attempts=await Promise.all(['one','two'].map(name=>app.inject({method:'PUT',url:'/api/v1/'+secondPath,headers:{authorization:'Bearer '+tokens.get(owner)},payload:{...input,name,expectedRevision:null}})));
    assert.deepEqual(attempts.map(result=>result.statusCode).sort(),[200,409],'concurrent stale edits cannot overwrite each other');
    const resumed=await call(owner,'GET','fission-batches/'+first.id);assert.deepEqual(resumed.items[0].draft.productBrief.facts,input.facts);
    const copy=await call(owner,'POST','fission-batches/'+first.id+'/copy',{requestKey:randomUUID()});
    assert.deepEqual(copy.items[0].draft.productBrief.facts,input.facts);
    const task=randomUUID();
    await query("INSERT INTO generation_tasks(id,workspace_id,product_id,video_id,task_type,status,idempotency_key,created_by) VALUES($1,$2,$3,$4,'storyboard','queued',$1::uuid::text,$5)",[task,workspace,product,source,owner]);
    await query("INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,revision) VALUES($1,$2,$3,$4,'storyboard',1)",[task,first.id,item.id,workspace]);
    assert.equal((await taskProductBrief(workspace,task))?.name,input.name,'workers load the task brief rather than the shared product');
    await call(owner,'PUT',path,{...input,expectedRevision:saved.revision},409);
    await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[task]);
    await query("INSERT INTO generation_versions(workspace_id,task_id,version,parameters,created_by) VALUES($1,$2,1,$3::jsonb,$4)",[workspace,task,JSON.stringify({productBrief:saved}),owner]);
    await query("UPDATE fission_batch_items SET draft=draft-'productBrief' WHERE id=$1",[item.id]);
    assert.equal((await call(owner,'GET',path)).name,input.name,'legacy recovery uses owned generation evidence');
    assert.equal((await taskProductBrief(workspace,task))?.name,input.name,'worker recovery follows the same evidence');
    const videoAsset=randomUUID(),reference=randomUUID();
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','reference.mp4','video','video/mp4',100,'ready')",[videoAsset,workspace]);
    await query('UPDATE video_materials SET asset_id=$2 WHERE id=$1',[source,videoAsset]);
    await query("INSERT INTO generation_tasks(id,workspace_id,video_id,task_type,status,idempotency_key,created_by) VALUES($1,$2,$3,'frame-analysis','succeeded',$1::uuid::text,$4)",[reference,workspace,source,owner]);
    await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters) VALUES($1,$2,1,$3::jsonb)',[workspace,reference,JSON.stringify({
      analysisEvidence:{analysisBasis:'video-frames',audioAnalyzed:true,videoId:source,inputAssetId:videoAsset,durationSeconds:5,frames:[{assetId:videoAsset,timeSeconds:0}],referenceCoverage:{mode:'visual-only',omittedSegments:1}},
      aiStructuredOutput:{scene:'Cup',creativeMethod:{hookPattern:'Question',pacing:'Fast',demonstration:'Details',conversion:'Specifications',reusableTechniques:['Close up'],avoidCopying:['Original creator']},shots:[{visual:'Reference cup',sellingPoint:'Example',sourceStartSeconds:0,sourceEndSeconds:5}]},
    })]);
    const snapshot=await withTransaction(client=>captureGenerationInput(client,workspace,{productId:product,videoId:source,parameters:{sourceAssetId:videoAsset,analysisTaskId:reference,productBriefRevision:saved.revision}},{batchId:first.id,itemId:item.id}));
    assert.equal(snapshot.brief.name,input.name,'durable generation snapshots use owned history evidence, not shared product metadata');
    assert.deepEqual(snapshot.imageAssetIds,[picture]);
    const legacyEmpty=await call(owner,'POST','fission-batches',entry());
    await query("UPDATE fission_batch_items SET draft=draft-'productBrief' WHERE id=$1",[legacyEmpty.items[0].id]);
    const noEvidence=await call(owner,'GET','fission-batches/'+legacyEmpty.id+'/items/'+legacyEmpty.items[0].id+'/product-brief');
    assert.deepEqual(noEvidence.facts,[],'missing ownership evidence never falls back to shared private data');
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,0);
  }finally{await app.close();await dispose();}
});
