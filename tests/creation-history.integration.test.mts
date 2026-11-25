import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('creation history supports archive, search, independent copies and safe deletion',{skip:!process.env.DATABASE_URL,timeout:60000},async()=>{
  const dispose=await billingTestDatabase();
  const app=buildApp();app.log.level='silent';
  const org=randomUUID(),workspace=randomUUID(),otherWorkspace=randomUUID(),user=randomUUID(),otherUser=randomUUID(),product=randomUUID(),source=randomUUID();
  let token='';
  const call=async(method:'GET'|'POST'|'PATCH'|'PUT'|'DELETE',url:string,payload?:unknown,status=200)=>{
    const response=await app.inject({method,url,headers:{authorization:'Bearer '+token},...(payload?{payload}:{})});
    assert.equal(response.statusCode,status,response.body);return response.json().data;
  };
  try{
    await withTransaction(async c=>{
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'History fixture']);
      for(const id of [workspace,otherWorkspace])await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[id,org,'History fixture']);
      for(const id of [user,otherUser]){
        await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@test.invalid','History operator']);
        await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[id,workspace]);
      }
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,otherWorkspace]);
      await c.query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)',[product,workspace,'History product']);
      await c.query(`INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,metadata) VALUES($1,$2,$3,$4,'pending','{"sourceUrl":"https://example.invalid/history.mp4","downloadStatus":"link_only"}'::jsonb)`,[source,workspace,product,'History source']);
    });
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,user]);
    token=(await createSession(user,workspace)).token;
    const originalRequestKey=randomUUID();
    const batch=await call('POST','/api/v1/fission-batches',{sourceIds:[source],requestKey:originalRequestKey});
    const path='/api/v1/fission-batches/'+batch.id;
    await call('PATCH',path+'/items/'+batch.items[0].id,{revision:batch.items[0].revision,draft:{requiredFacts:['Saved fact']}});
    await call('PATCH',path+'/metadata',{title:'Persistent creative'});
    const preparations=await call('POST','/api/v1/recreation-sessions');
    const first=await call('GET','/api/v1/creation-history');
    assert.equal(first.total,1);assert.equal(first.items[0].name,'Persistent creative');
    await call('POST','/api/auth/logout');
    await call('GET','/api/v1/creation-history',undefined,401);
    token=(await createSession(user,workspace)).token;
    assert.equal((await call('GET',path)).items[0].draft.requiredFacts[0],'Saved fact');
    assert.equal((await call('GET','/api/v1/creation-history?q=History%20product')).total,1);
    assert.equal((await call('GET','/api/v1/creation-history?q='+batch.id)).total,1);
    assert.equal((await call('GET','/api/v1/creation-history?q=NoMatch')).total,0);
    assert.equal((await call('GET','/api/v1/creation-preparations')).items[0].id,preparations.id);
    await call('GET','/api/v1/creation-history?from=invalid',undefined,400);
    await call('PATCH',path+'/metadata',{title:'   '},400);
    token=(await createSession(otherUser,workspace)).token;
    assert.equal((await call('GET','/api/v1/creation-history')).total,0);
    assert.equal((await call('GET','/api/v1/creation-preparations')).total,0);
    for(const suffix of ['', '/history'])await call('GET',path+suffix,undefined,404);
    await call('POST',path+'/copy',{requestKey:randomUUID()},404);
    await call('PATCH',path+'/metadata',{title:'Not mine'},404);
    await call('DELETE',path,undefined,404);
    token=(await createSession(user,otherWorkspace)).token;
    assert.equal((await call('GET','/api/v1/creation-history')).total,0);
    await call('GET',path,undefined,404);
    await call('DELETE',path,undefined,404);
    token=(await createSession(user,workspace)).token;
    await call('PATCH',path+'/metadata',{archived:true});
    assert.equal((await call('GET','/api/v1/creation-history')).total,0);
    assert.equal((await call('GET','/api/v1/creation-history?archived=true')).total,1);
    assert.equal((await call('GET',path)).id,batch.id);
    const requestKey=randomUUID(),copy=await call('POST',path+'/copy',{requestKey});
    assert.equal((await call('POST',path+'/copy',{requestKey})).id,copy.id);
    assert.equal(copy.items[0].draft.requiredFacts[0],'Saved fact');
    assert.notEqual(copy.items[0].id,batch.items[0].id);assert.equal(copy.archivedAt,null);
    assert.equal(copy.copiedFromBatchId,batch.id);assert.equal(copy.items[0].storyboardConfirmed,false);
    assert.equal((await call('GET','/api/v1/creation-history?pageSize=1')).pageInfo.hasNextPage,false);
    await call('PATCH',path+'/metadata',{archived:false});
    assert.equal((await call('GET','/api/v1/creation-history?pageSize=1')).pageInfo.hasNextPage,true);
    assert.equal((await call('GET','/api/v1/creation-history?page=2&pageSize=1')).items.length,1);
    await query(`UPDATE video_materials SET metadata=metadata||jsonb_build_object('recreationSessionId',$2::text) WHERE id=$1`,[source,preparations.id]);
    assert.deepEqual((await call('GET','/api/v1/recreation-sessions/'+preparations.id)).sourceVideoIds,[source]);
    const picture=randomUUID();
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'image','image/png',100,'ready')",[picture,workspace,picture+'.png']);
    const prepared=await call('PUT','/api/v1/recreation-sessions/'+preparations.id,{...preparations,imageAssetIds:[picture]});
    const recreation=await call('POST','/api/v1/fission-batches',{sourceIds:[source],recreationSessionId:preparations.id,requestKey:randomUUID()});
    const recreationCopy=await call('POST','/api/v1/fission-batches/'+recreation.id+'/copy',{requestKey:randomUUID()});
    assert.notEqual(recreationCopy.recreationSessionId,preparations.id);
    const copiedBrief=await call('GET','/api/v1/recreation-sessions/'+recreationCopy.recreationSessionId);
    assert.deepEqual(copiedBrief.sourceVideoIds,[source],'copied preparation restores its batch sources without rewriting original video metadata');
    assert.equal(copiedBrief.revision,prepared.revision);
    assert.deepEqual(copiedBrief.imageAssetIds,[picture]);
    const {sourceVideoIds,...editableBrief}=copiedBrief;
    await call('PUT','/api/v1/recreation-sessions/'+recreationCopy.recreationSessionId,{...editableBrief,name:'Independent copy'});
    assert.equal((await call('GET','/api/v1/recreation-sessions/'+preparations.id)).name,preparations.name);
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks'))!.rows[0].n,0);
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations'))!.rows[0].n,0);

    const activeTask=randomUUID(),latestTask=randomUUID(),output=randomUUID(),outputAsset=randomUUID();
    await withTransaction(async c=>{
      await c.query(
        "INSERT INTO generation_tasks(id,workspace_id,product_id,video_id,task_type,status,idempotency_key,created_by,created_at) VALUES($1,$3,$4,$5,'frame-analysis','running',$1::uuid::text,$6,now()-interval '1 minute'),($2,$3,$4,$5,'frame-analysis','succeeded',$2::uuid::text,$6,now())",
        [activeTask,latestTask,workspace,product,source,user]);
      await c.query("INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,revision,dispatched) VALUES($1,$3,$4,$5,'transcript',1,true),($2,$3,$4,$5,'transcript',2,true)",
        [activeTask,latestTask,batch.id,batch.items[0].id,workspace]);
      await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'video','video/mp4',100,'ready')",[outputAsset,workspace,outputAsset+'.mp4']);
      await c.query("INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title,review_status,metadata) VALUES($1,$2,$3,$4,'Generated fixture','pending',jsonb_build_object('generationTaskId',$5::text))",[output,workspace,product,outputAsset,latestTask]);
    });
    const historyById='/api/v1/creation-history?q='+batch.id;
    assert.equal((await call('GET',historyById)).items[0].hasActiveTasks,true,'an older active attempt still blocks deletion');
    await call('DELETE',path,undefined,409);
    await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[activeTask]);
    assert.equal((await call('GET',historyById)).items[0].hasActiveTasks,false);
    await call('PATCH',path+'/metadata',{archived:true});
    assert.equal((await call('GET',historyById+'&archived=true')).total,1);
    assert.deepEqual(await call('DELETE',path),{id:batch.id});
    assert.deepEqual(await call('DELETE',path),{id:batch.id});
    assert.equal((await call('GET',historyById+'&archived=true')).total,0);
    for(const suffix of ['', '/history'])await call('GET',path+suffix,undefined,404);
    await call('PATCH',path+'/metadata',{archived:false},404);
    await call('POST',path+'/copy',{requestKey:randomUUID()},404);
    assert.equal((await call('GET','/api/v1/creation-history?q='+copy.id)).items[0].copiedFromBatchId,null);
    assert.equal((await call('GET','/api/v1/fission-batches/'+copy.id)).id,copy.id);
    await call('POST','/api/v1/fission-batches',{sourceIds:[source],requestKey:originalRequestKey},404);
    const next=await call('POST','/api/v1/fission-batches',{sourceIds:[source],requestKey:randomUUID()});
    assert.notEqual(next.id,batch.id);
    assert.equal((await query('SELECT count(*)::int AS n FROM generation_tasks WHERE id IN ($1,$2)',[activeTask,latestTask]))!.rows[0].n,2);
    assert.equal((await query('SELECT count(*)::int AS n FROM video_materials WHERE id IN ($1,$2)',[source,output]))!.rows[0].n,2);
    assert.equal((await query('SELECT deleted_at FROM assets WHERE id=$1',[outputAsset]))!.rows[0].deleted_at,null);
    const failedTasks=await call('GET','/api/v1/generation-tasks?status=failed');
    assert.equal(failedTasks.items[0].id,activeTask);
    assert.equal(failedTasks.items[0].batchId,batch.id);
    assert.equal(failedTasks.items[0].batchDeleted,true);
    await call('POST','/api/v1/generation-tasks/'+activeTask+'/retry',{},409);
  }finally{await app.close();await dispose();}
});
