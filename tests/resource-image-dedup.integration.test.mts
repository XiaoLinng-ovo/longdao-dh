import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import sharp from 'sharp';
import {buildApp} from '../apps/server/src/app.js';
import {getPool,query,withTransaction} from '../apps/server/src/infrastructure/postgres.js';
import {createSession} from '../apps/server/src/infrastructure/session.js';
import {S3CompatibleStorage} from '../apps/server/src/infrastructure/storage.js';
import {archiveAsset} from '../apps/server/src/modules/resource-center-service.js';
import {maintainResourceImages,rollbackResourceImageBatch} from '../apps/server/src/modules/resource-image-maintenance.js';
import {hashDistance} from '../apps/server/src/modules/resource-image-groups.js';
import {imageDigest,visualFingerprint} from '../apps/server/src/modules/image-identity.js';
import {billingTestDatabase} from './billing-test-database.mts';

test('three-phase image dedup with isolated database and mocked object storage',{timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const original={put:S3CompatibleStorage.prototype.putObject,inspect:S3CompatibleStorage.prototype.inspectObject,read:S3CompatibleStorage.prototype.readObject,delete:S3CompatibleStorage.prototype.deleteObject};
  const objects=new Map<string,Buffer>();let writes=0,offline=false,denied=false;
  S3CompatibleStorage.prototype.putObject=async function(input){if(offline)throw Error('Storage connection refused');writes++;objects.set(input.objectKey,Buffer.from(input.body));return {bucket:this.defaultBucket,objectKey:input.objectKey,byteSize:Buffer.byteLength(input.body)};};
  S3CompatibleStorage.prototype.inspectObject=async(_bucket,key)=>{if(denied)throw Error('Access denied');const bytes=objects.get(key);return bytes?{byteSize:bytes.length}:null;};
  S3CompatibleStorage.prototype.readObject=async(_bucket,key)=>{const bytes=objects.get(key);if(!bytes)throw Error('missing');return bytes;};
  S3CompatibleStorage.prototype.deleteObject=async(_bucket,key)=>objects.delete(key);
  const org=randomUUID(),ws=randomUUID(),ws2=randomUUID(),user=randomUUID(),user2=randomUUID(),other=randomUUID();
  let token='',token2='',otherToken='';const png=await sharp({create:{width:12,height:12,channels:3,background:'#ee3355'}}).png().toBuffer();
  const call=async(method:string,url:string,payload?:unknown,auth=token,extra:Record<string,string>={})=>app.inject({method:method as 'POST',url,headers:{authorization:'Bearer '+auth,'content-type':Buffer.isBuffer(payload)?'image/png':'application/json',...extra},...(payload!==undefined?{payload:Buffer.isBuffer(payload)?payload:JSON.stringify(payload)}: {})});
  const upload=(bytes=png,attempt=randomUUID(),title='原始名称',auth=token)=>call('POST','/api/v1/assets/images',bytes,auth,{'x-upload-attempt-id':attempt,'x-resource-title':encodeURIComponent(title)});
  const list=async(visibility='visible',extra='')=>{const r=await call('GET','/api/v1/resource-center/items?category=image&visibility='+visibility+extra);assert.equal(r.statusCode,200,r.body);return r.json().data;};
  const fixture=async(bytes:Buffer,hidden=false)=>{const id=randomUUID(),key=ws+'/history/'+id;objects.set(key,bytes);
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,checksum) VALUES($1,$2,'fixture',$3,'image','image/png',$4,'ready',$5)`,[id,ws,key,bytes.length,'forged-client-checksum']);
    const resource=await withTransaction(client=>archiveAsset(client,{workspaceId:ws,userId:user,type:'upload',sourceId:id},id));
    if(hidden)await query('INSERT INTO resource_user_state(workspace_id,user_id,resource_id,hidden_at) VALUES($1,$2,$3,now())',[ws,user,resource]);
    return {id,key,resource};};
  try{
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Dedup isolated test']);
    for(const id of [ws,ws2])await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[id,org,'Dedup workspace']);
    for(const [id,scope] of [[user,ws],[user2,ws],[other,ws2]]){
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@test.invalid','Dedup tester']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[id,scope]);
      const session=await createSession(id,scope);if(id===user)token=session.token;else if(id===user2)token2=session.token;else otherToken=session.token;
    }
    let first:any;
    await t.test('new, replay, sequential and concurrent requests avoid object and card duplication',async()=>{
      const attempt=randomUUID(),r=await upload(png,attempt);assert.equal(r.statusCode,201,r.body);first=r.json().data;
      assert.equal(first.resourceCenter.outcome,'new');assert.equal(writes,1);
      const replay=await upload(png,attempt);assert.equal(replay.statusCode,201,replay.body);assert.equal(replay.json().data.replayed,true);
      const conflict=await upload(png,attempt,'changed');assert.equal(conflict.statusCode,409);
      const concurrent=await Promise.all(Array.from({length:5},()=>upload(png,randomUUID(),'renamed.png')));
      concurrent.forEach(response=>{assert.equal(response.statusCode,201,response.body);assert.equal(response.json().data.id,first.id);assert.equal(response.json().data.resourceCenter.outcome,'reused');});
      assert.equal(writes,1);assert.equal((await list()).total,1);assert.equal((await list()).items[0].title,'原始名称');
    });
    await t.test('a held content lock times out without a new object and retries safely',async()=>{
      const holder=await getPool()!.connect(),before=writes;
      try{
        await holder.query('BEGIN');
        await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['image:'+ws+':'+user+':'+imageDigest(png)]);
        const started=performance.now(),response=await upload(png);
        assert.equal(response.statusCode,503,response.body);assert.equal(response.json().error.code,'IMAGE_RESOURCE_BUSY');
        assert.ok(performance.now()-started<10000);assert.equal(writes,before);
      }finally{await holder.query('ROLLBACK');holder.release();}
      assert.equal((await upload(png)).statusCode,201);assert.equal(writes,before);
    });
    await t.test('group rename and hide survive replay; explicit new upload restores',async()=>{
      const id=first.resourceCenter.itemId;
      assert.equal((await call('PATCH','/api/v1/resource-center/items/'+id,{title:'人工名称'})).statusCode,200);
      assert.equal((await call('POST','/api/v1/resource-center/manage',{ids:[id],action:'hide'})).statusCode,200);
      assert.equal((await list()).total,0);assert.equal((await list('hidden')).total,1);
      const restored=await upload();assert.equal(restored.json().data.resourceCenter.outcome,'restored');
      assert.equal((await list()).items[0].title,'人工名称');
    });
    await t.test('another user or workspace receives independent new receipt',async()=>{
      for(const auth of [token2,otherToken]){const response=await upload(png,randomUUID(),'另一用户',auth);assert.equal(response.statusCode,201,response.body);assert.equal(response.json().data.resourceCenter.outcome,'new');assert.notEqual(response.json().data.id,first.id);}
      assert.equal((await call('GET','/api/v1/resource-center/items/'+first.resourceCenter.itemId,undefined,token2)).statusCode,404);
    });
    await t.test('missing object is resaved, storage read failures do not pretend successful reuse',async()=>{
      objects.delete(first.objectKey);const response=await upload();assert.equal(response.statusCode,201,response.body);
      assert.equal(response.json().data.resourceCenter.outcome,'resaved');assert.notEqual(response.json().data.id,first.id);assert.equal((await list()).total,1);assert.equal((await list()).items[0].assetId,response.json().data.id);
      denied=true;const forbidden=await upload();denied=false;assert.equal(forbidden.statusCode,503,forbidden.body);
      const unique=await sharp(png).resize(15,15).png().toBuffer();offline=true;const failed=await upload(unique);offline=false;assert.equal(failed.statusCode,503,failed.body);
    });
    let batchId='';let hist:any[]=[];
    await t.test('historical dry run writes nothing, apply groups only verified bytes without rewriting sources',async()=>{
      const historical=await sharp(png).resize(30,30).png().toBuffer();hist=[await fixture(historical),await fixture(historical),await fixture(historical,true)];
      const baseline=(await query('SELECT count(*)::int n FROM resource_image_group_members'))!.rows[0].n;
      const preview=await maintainResourceImages({workspaceId:ws,userId:user,limit:100});assert.equal(preview.mode,'dry-run');assert.equal((await query('SELECT count(*)::int n FROM resource_image_group_members'))!.rows[0].n,baseline);
      const sources=(await query('SELECT * FROM resource_item_sources ORDER BY id'))!.rows;
      const report=await maintainResourceImages({workspaceId:ws,userId:user,apply:true,limit:100});batchId=report.batchId!;
      assert.equal(report.freedBytes,0);assert.equal(report.items.filter(i=>i.status==='indexed').length>=3,true);
      assert.deepEqual((await query('SELECT * FROM resource_item_sources ORDER BY id'))!.rows,sources);
      assert.equal((await list()).total,2);
      const duplicate=(await list()).items.find((i:any)=>i.assetIds.includes(hist[0].id));assert.equal(duplicate.duplicateCount,2);assert.equal(duplicate.sources.length,2);
      const again=await maintainResourceImages({workspaceId:ws,userId:user,apply:true,limit:100});assert.equal(again.addedMemberships,0);
      await call('PATCH','/api/v1/resource-center/items/'+duplicate.id,{title:'整理后名称'});
      await call('POST','/api/v1/resource-center/manage',{ids:[duplicate.id],action:'hide'});
      assert.equal((await list()).total,1);
      await maintainResourceImages({workspaceId:ws,userId:user,apply:true,limit:100});assert.equal((await list()).total,1);
      const rollback=await rollbackResourceImageBatch({workspaceId:ws,userId:user,batchId});assert.equal(rollback.deletedAssets,0);
      for(const item of hist){const state=(await query('SELECT * FROM resource_user_state WHERE workspace_id=$1 AND user_id=$2 AND resource_id=$3',[ws,user,item.resource]))!.rows[0];assert.equal(state.title_override,'整理后名称');assert.ok(state.hidden_at);}
    });
    await t.test('concurrent resume never rewinds checkpoints or revives a rolled-back batch',async()=>{
      const initial=await maintainResourceImages({workspaceId:ws,userId:user,apply:true,limit:1});
      assert.ok(initial.hasMore);
      let arrivals=0,release!:()=>void;
      const gate=new Promise<void>(resolve=>{release=resolve;});
      const inspect=S3CompatibleStorage.prototype.inspectObject;
      const racing={inspectObject:async(bucket:string,key:string)=>{if(++arrivals===2)release();await gate;return inspect.call(racing,bucket,key);},
        readObject:S3CompatibleStorage.prototype.readObject} as S3CompatibleStorage;
      const results=await Promise.allSettled([1,2].map(()=>maintainResourceImages({workspaceId:ws,userId:user,apply:true,batchId:initial.batchId!,limit:1},racing)));
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      const rejected=results.find(result=>result.status==='rejected') as PromiseRejectedResult;
      assert.equal(rejected.reason.code,'IMAGE_MAINTENANCE_CHECKPOINT_CHANGED');
      const state=(await query('SELECT checkpoint,scanned,state FROM resource_image_dedup_batches WHERE id=$1',[initial.batchId]))!.rows[0];
      assert.equal(state.scanned,2);assert.ok(state.checkpoint>initial.nextCheckpoint!);
      let entered!:()=>void,finish!:()=>void;
      const started=new Promise<void>(resolve=>{entered=resolve;}),waiting=new Promise<void>(resolve=>{finish=resolve;});
      const paused={inspectObject:async(bucket:string,key:string)=>{entered();await waiting;return inspect.call(paused,bucket,key);},
        readObject:S3CompatibleStorage.prototype.readObject} as S3CompatibleStorage;
      const running=maintainResourceImages({workspaceId:ws,userId:user,apply:true,batchId:initial.batchId!,limit:1},paused);
      await started;await rollbackResourceImageBatch({workspaceId:ws,userId:user,batchId:initial.batchId!});
      const rejection=assert.rejects(running,(error:any)=>error.code==='IMAGE_MAINTENANCE_BATCH_CLOSED');finish();await rejection;
      const rolledBack=(await query('SELECT checkpoint,scanned,state FROM resource_image_dedup_batches WHERE id=$1',[initial.batchId]))!.rows[0];
      assert.equal(rolledBack.state,'rolled-back');assert.equal(rolledBack.scanned,state.scanned);assert.equal(rolledBack.checkpoint,state.checkpoint);
    });
    await t.test('visual candidates are manual-only, personal and omit identical files',async()=>{
      const cover=await readFile(new URL('../demo/assets/covers/skincare1.jpg',import.meta.url));
      const a=await sharp(cover).png().toBuffer(),b=await sharp(cover).resize({width:160}).png().toBuffer();
      assert.ok(hashDistance((await visualFingerprint(a))!,(await visualFingerprint(b))!)<30);
      await upload(a);await upload(b);
      const count=(await query('SELECT count(*)::int n FROM assets'))!.rows[0].n;
      const response=await call('GET','/api/v1/resource-center/image-similarity?threshold=64');assert.equal(response.statusCode,200,response.body);const data=response.json().data;
      assert.ok(data.pairs.length>0);assert.ok(data.coverage.indexed>0);
      for(const pair of data.pairs)for(const item of [pair.left,pair.right]){assert.equal('visual_hash' in item,false);assert.equal('content_hash' in item,false);}assert.equal((await query('SELECT count(*)::int n FROM assets'))!.rows[0].n,count);
      const foreign=await call('GET','/api/v1/resource-center/image-similarity?threshold=64',undefined,token2);assert.equal(foreign.json().data.pairs.length,0);
      const pages=await list('visible','&pageSize=1');assert.equal(pages.items.length,1);assert.ok(pages.pageInfo.nextCursor);
      const next=await list('visible','&pageSize=1&cursor='+pages.pageInfo.nextCursor);assert.notEqual(next.items[0].id,pages.items[0].id);
      const summary=await call('GET','/api/v1/resource-center/summary');assert.equal(summary.json().data.categories.image,(await list()).total);
    });
    await t.test('existing shared assets retain independent personal group states and revoked permissions',async()=>{
      const shared=await fixture(await sharp(png).resize(42,42).png().toBuffer());
      await maintainResourceImages({workspaceId:ws,userId:user,apply:true,limit:100});
      await withTransaction(client=>archiveAsset(client,{workspaceId:ws,userId:user2,type:'manual',sourceId:shared.id},shared.id));
      const ownerItem=(await list()).items.find((item:any)=>item.assetIds.includes(shared.id));
      const peerResponse=await call('GET','/api/v1/resource-center/items?category=image',undefined,token2);
      const peerItem=peerResponse.json().data.items.find((item:any)=>item.assetIds.includes(shared.id));
      assert.equal(ownerItem.id,peerItem.id);
      assert.equal((await call('PATCH','/api/v1/resource-center/items/'+peerItem.id,{title:'另一用户的个人名称'},token2)).statusCode,200);
      assert.notEqual((await list()).items.find((item:any)=>item.id===ownerItem.id).title,'另一用户的个人名称');
      await call('POST','/api/v1/resource-center/manage',{ids:[peerItem.id],action:'hide'},token2);
      assert.ok((await list()).items.some((item:any)=>item.id===ownerItem.id));
      const repeated=await upload(objects.get(shared.key)!);assert.equal(repeated.statusCode,201,repeated.body);assert.equal(repeated.json().data.resourceCenter.outcome,'reused');
      await query('UPDATE resource_item_sources SET revoked_at=now() WHERE workspace_id=$1 AND user_id=$2 AND resource_id=$3',[ws,user2,shared.resource]);
      assert.equal((await call('GET','/api/v1/resource-center/items/'+peerItem.id,undefined,token2)).statusCode,404);
    });
  }finally{
    S3CompatibleStorage.prototype.putObject=original.put;S3CompatibleStorage.prototype.inspectObject=original.inspect;S3CompatibleStorage.prototype.readObject=original.read;S3CompatibleStorage.prototype.deleteObject=original.delete;
    await app.close();await dispose();
  }
});

