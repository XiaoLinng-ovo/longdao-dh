import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage, S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';
import { archiveAsset, syncMaterialResource } from '../apps/server/src/modules/resource-center-service.ts';
import { allowSnapshotImageUrl, processSnapshotImageArchive } from '../apps/server/src/modules/selection-snapshot-archive.ts';
import { downloadPublicImage } from '../apps/server/src/infrastructure/video-ingest.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('snapshot image policy rejects unknown hosts before DNS, including deceptive suffixes',async()=>{
  const previous=process.env.SNAPSHOT_IMAGE_ALLOWED_HOSTS;
  try {
    process.env.SNAPSHOT_IMAGE_ALLOWED_HOSTS='images.example.invalid';
    for(const value of ['https://p.byteimg.com/a','https://images.example.invalid/a']) assert.equal(allowSnapshotImageUrl(new URL(value)),true);
    for(const value of ['http://p.byteimg.com/a','https://byteimg.com.evil.invalid/a','https://user@p.byteimg.com/a','https://127.0.0.1/a','https://images.example.invalid:444/a']) assert.equal(allowSnapshotImageUrl(new URL(value)),false);
    await assert.rejects(downloadPublicImage('https://not-allowed.invalid/a',allowSnapshotImageUrl),/域名/);
    await assert.rejects(downloadPublicImage('https://127.0.0.1/a',()=>true),/内网/);
  } finally {if(previous===undefined)delete process.env.SNAPSHOT_IMAGE_ALLOWED_HOSTS;else process.env.SNAPSHOT_IMAGE_ALLOWED_HOSTS=previous;}
});

test('resource center phase three: dual marks, frozen snapshots, bounded archive and identity upgrades',{
  skip:!process.env.DATABASE_URL,timeout:120000,
},async t=>{
  const dispose=await billingTestDatabase();
  const workspace=randomUUID(),otherWorkspace=randomUUID(),org=randomUUID(),owner=randomUUID(),peer=randomUUID(),outsider=randomUUID(),reviewer=randomUUID();
  const storage=getObjectStorage(),methods=S3CompatibleStorage.prototype;
  const original={isConfigured:methods.isConfigured,ensureBucket:methods.ensureBucket,putObject:methods.putObject,deleteObject:methods.deleteObject,inspectObject:methods.inspectObject,readObject:methods.readObject};
  let writes=0;
  methods.isConfigured=()=>true;methods.ensureBucket=async()=>storage.defaultBucket;
  methods.putObject=async input=>{writes++;return{bucket:storage.defaultBucket,objectKey:input.objectKey,byteSize:input.body.length};};
  methods.deleteObject=async()=>true;
  methods.inspectObject=async()=>({byteSize:20});
  const app=buildApp();app.log.level='silent';const tokens=new Map<string,string>();
  const request=async(method:'GET'|'POST'|'PUT'|'DELETE',url:string,user=owner,payload?:unknown,status=200)=>{
    const response=await app.inject({method,url,headers:{authorization:'Bearer '+tokens.get(user),...(payload===undefined?{}:{'content-type':'application/json'})},...(payload===undefined?{}:{payload:JSON.stringify(payload)})});
    assert.equal(response.statusCode,status,response.body);return response.json().data;
  };
  const items=(user=owner,suffix='')=>request('GET','/api/v1/resource-center/items'+suffix,user);
  const asset=async(type='image',metadata:Record<string,unknown>={})=>{
    const id=randomUUID();await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1::uuid,$2,'fixture',$1::text,$3,$4,99,'ready',$5::jsonb)",[id,workspace,type,type==='image'?'image/png':'video/mp4',JSON.stringify(metadata)]);return id;
  };
  const product=async(imageUrl?:string,metadata:Record<string,unknown>={})=>{
    const id=randomUUID();await query("INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,'保存时商品',$3::jsonb)",[id,workspace,JSON.stringify({imageUrl,...metadata})]);return id;
  };
  const snapshot=(ids:string[])=>request('POST','/api/v1/selection-snapshots',owner,{productIds:ids,name:'冻结快照'},201);
  methods.readObject=async()=>image;
  const image=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,1,2,3,4]);
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Phase three test']);
    for(const id of [workspace,otherWorkspace])await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[id,org,'Phase three']);
    for(const [id,scope,role] of [[owner,workspace,'platform_admin'],[peer,workspace,'platform_admin'],[outsider,otherWorkspace,'platform_admin'],[reviewer,workspace,'reviewer']]){
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@test.invalid','Phase three user']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,scope,role]);tokens.set(id,(await createSession(id,scope)).token);
    }
    await t.test('independent marks deduplicate, preserve remaining reasons and never ingest or bill',async()=>{
      const id=randomUUID();await query("INSERT INTO video_materials(id,workspace_id,title,review_status,metadata) VALUES($1,$2,'外链素材','pending',$3::jsonb)",[id,workspace,JSON.stringify({requiresIngest:true,downloadStatus:'link_only',sourceUrl:'https://example.invalid/v'})]);
      const beforeWrites=writes;
      const liked=await request('PUT','/api/v1/video-likes/'+id);
      assert.equal(liked.liked,true);assert.equal(liked.resourceCenter.saved,true);
      const favorite=await request('PUT','/api/v1/video-favorites/'+id);
      assert.equal(favorite.resourceCenter.itemId,liked.resourceCenter.itemId);
      await Promise.all(Array.from({length:4},()=>request('PUT','/api/v1/video-likes/'+id)));
      const detail=await request('GET','/api/v1/resource-center/items/'+liked.resourceCenter.itemId);
      assert.equal(detail.liked,true);assert.equal(detail.favorite,true);assert.equal(detail.sources.length,2);assert.equal(detail.status,'pending');
      assert.equal((await items(peer)).total,0);await request('GET','/api/v1/resource-center/items/'+detail.id,outsider,undefined,404);
      await request('PUT','/api/v1/video-likes/'+id,outsider,undefined,404);
      await request('PUT','/api/v1/video-likes/'+id,reviewer);
      assert.equal((await items(reviewer)).total,1);
      await request('DELETE','/api/v1/video-favorites/'+id);
      assert.equal((await request('GET','/api/v1/resource-center/items/'+detail.id)).liked,true);
      await request('DELETE','/api/v1/video-likes/'+id);
      await request('GET','/api/v1/resource-center/items/'+detail.id,owner,undefined,404);
      assert.equal((await query('SELECT count(*)::int AS n FROM video_materials WHERE id=$1',[id]))!.rows[0].n,1);
      assert.equal(writes,beforeWrites);
      for(const table of ['video_download_jobs','generation_tasks','billing_ledger']) {
        if((await query('SELECT to_regclass($1) AS name',[table]))?.rows[0].name)assert.equal((await query('SELECT count(*)::int AS n FROM '+table))!.rows[0].n,0);
      }
    });
    await t.test('pending original upgrades in place and merges upload reasons and personal state',async()=>{
      const material=randomUUID();await query("INSERT INTO video_materials(id,workspace_id,title,review_status,metadata) VALUES($1,$2,'原视频','pending','{\"requiresIngest\":true,\"downloadStatus\":\"link_only\",\"sourceUrl\":\"https://example.invalid/v\"}')",[material,workspace]);
      const marked=await request('PUT','/api/v1/video-likes/'+material);const file=await asset('video');
      const duplicate=await withTransaction(client=>archiveAsset(client,{workspaceId:workspace,userId:owner,type:'upload',sourceId:file},file));
      await query('INSERT INTO resource_user_state(workspace_id,user_id,resource_id,title_override) VALUES($1,$2,$3,$4)',[workspace,owner,duplicate,'我的命名']);
      await withTransaction(async client=>{await client.query('UPDATE video_materials SET asset_id=$2 WHERE id=$1',[material,file]);await syncMaterialResource(client,workspace,material,file);});
      const detail=await request('GET','/api/v1/resource-center/items/'+marked.resourceCenter.itemId);
      assert.equal(detail.assetId,file);assert.equal(detail.status,'ready');assert.equal(detail.title,'我的命名');assert.equal(detail.sources.length,2);
      assert.equal((await query('SELECT count(*)::int AS n FROM resource_items WHERE workspace_id=$1 AND asset_id=$2',[workspace,file]))!.rows[0].n,1);
      await request('DELETE','/api/v1/video-likes/'+material);assert.equal((await request('GET','/api/v1/resource-center/items/'+detail.id)).sources[0].type,'upload');
    });
    let frozen:any,productId:string;
    await t.test('snapshot freezes the row and URL before asynchronous work; missing pictures are explicit',async()=>{
      productId=await product('https://p.byteimg.com/original.png');const missing=await product();frozen=await snapshot([productId,missing,productId]);
      assert.deepEqual(frozen.resourceCenter,{saved:false,ready:0,pending:1,missing:1,failed:0});assert.equal(frozen.productIds.length,2);
      await query("UPDATE products SET title='改名后的商品',metadata=$2::jsonb WHERE id=$1",[productId,JSON.stringify({imageUrl:'https://p.byteimg.com/new.png'})]);
      const detail=await request('GET','/api/v1/selection-snapshots/'+frozen.id);
      const item=detail.items.find((row:any)=>row.productId===productId);assert.equal(item.productSnapshot.title,'保存时商品');assert.equal(item.productSnapshot.imageSourceUrl,'https://p.byteimg.com/original.png');
      assert.equal((await items(owner,'?snapshotId='+frozen.id)).total,0);
      const mine=await request('GET','/api/v1/selection-snapshots?mine=true&pageSize=1');
      assert.equal(mine.total,1);assert.equal(mine.items[0].id,frozen.id);
      assert.equal((await request('GET','/api/v1/selection-snapshots?mine=true',peer)).total,0);
      assert.equal((await request('GET','/api/v1/selection-snapshots',peer)).total,1);
      assert.equal((await request('GET','/api/v1/selection-snapshots?mine=true',outsider)).total,0);
      await request('GET','/api/v1/selection-snapshots/'+frozen.id,outsider,undefined,404);
      await request('POST','/api/v1/selection-snapshots/'+frozen.id+'/retry-images',peer,undefined,404);
      await request('POST','/api/v1/selection-snapshots/'+frozen.id+'/retry-images',reviewer,undefined,403);
    });
    await t.test('archive failure preserves snapshot and bounded retries always use frozen URL',async()=>{
      const seen:string[]=[];
      for(let n=0;n<3;n++){
        await query('UPDATE selection_snapshot_items SET archive_next_at=now() WHERE snapshot_id=$1',[frozen.id]);
        await processSnapshotImageArchive(async url=>{seen.push(url);throw Error('secret-token');});
      }
      assert.deepEqual(seen,Array(3).fill('https://p.byteimg.com/original.png'));
      let detail=await request('GET','/api/v1/selection-snapshots/'+frozen.id);const failed=detail.items.find((row:any)=>row.productId===productId);
      assert.equal(failed.archiveStatus,'failed');assert.equal(failed.archiveAttempts,3);assert.equal(failed.archiveError.includes('secret-token'),false);
      assert.equal(await processSnapshotImageArchive(async()=>{throw Error('should not retry');}),false);
      await request('POST','/api/v1/selection-snapshots/'+frozen.id+'/retry-images');
      await processSnapshotImageArchive(async url=>{assert.equal(url,'https://p.byteimg.com/original.png');return image;});
      detail=await request('GET','/api/v1/selection-snapshots/'+frozen.id);assert.equal(detail.items.find((row:any)=>row.productId===productId).archiveStatus,'ready');
      const gallery=await items(owner,'?snapshotId='+frozen.id);assert.equal(gallery.total,1);assert.equal(gallery.items[0].sources[0].context.productId,productId);
      assert.equal((await items(peer,'?snapshotId='+frozen.id)).total,0);
    });
    await t.test('concurrent workers deduplicate identical image bytes while retaining all snapshot contexts',async()=>{
      const p1=await product('https://p.byteimg.com/same.png'),p2=await product('https://p.byteimg.com/same-2.png');const saved=await snapshot([p1,p2]);const before=writes;
      await Promise.all([processSnapshotImageArchive(async()=>image),processSnapshotImageArchive(async()=>image)]);
      const gallery=await items(owner,'?snapshotId='+saved.id);assert.equal(gallery.total,1);assert.equal(writes,before);
      assert.equal(gallery.items[0].sources.filter((row:any)=>row.id===saved.id).length,2);
      for(const id of [p1,p2])assert.equal((await items(owner,'?snapshotId='+saved.id+'&productId='+id)).total,1);
      assert.equal((await items(owner,'?snapshotId='+saved.id+'&productId='+productId)).total,0);
      assert.equal((await items(owner,'?source=upload&productId='+p1)).total,0);
    });
    await t.test('verified product cache is reused immediately without a download',async()=>{
      const id=await product('https://p.byteimg.com/cached.png'),hash=createHash('sha256').update('https://p.byteimg.com/cached.png').digest('hex');
      const cached=await asset('image',{kind:'product-main-image',productId:id,sourceHash:hash});
      await query('UPDATE assets SET byte_size=$2 WHERE id=$1',[cached,image.length]);
      await query("UPDATE products SET metadata=metadata || $2::jsonb WHERE id=$1",[id,JSON.stringify({mainImageCache:{assetId:cached,sourceHash:hash}})]);
      const saved=await snapshot([id]);assert.deepEqual(saved.resourceCenter,{saved:true,ready:1,pending:0,missing:0,failed:0});
      const gallery=(await items(owner,'?snapshotId='+saved.id)).items[0];
      assert.ok(gallery.assetIds.includes(cached));
      assert.equal((await request('GET','/api/v1/selection-snapshots/'+saved.id)).items[0].imageAssetId,cached);
    });
    await t.test('large cached selections bound foreground object reads and defer the rest',async()=>{
      const ids:string[]=[];
      for(let index=0;index<6;index++){
        const url='https://p.byteimg.com/bounded-'+index+'.png',id=await product(url),hash=createHash('sha256').update(url).digest('hex');
        const cached=await asset('image',{kind:'product-main-image',productId:id,sourceHash:hash});
        await query('UPDATE assets SET byte_size=$2 WHERE id=$1',[cached,image.length]);
        await query('UPDATE products SET metadata=metadata || $2::jsonb WHERE id=$1',[id,JSON.stringify({mainImageCache:{assetId:cached,sourceHash:hash}})]);ids.push(id);
      }
      let reads=0;const inspect=methods.inspectObject;
      methods.inspectObject=async(...args)=>{reads++;return inspect.apply(storage,args);};
      try{
        const saved=await snapshot(ids);assert.ok(reads<=4);assert.ok(saved.resourceCenter.pending>=2);
        assert.equal(saved.resourceCenter.ready+saved.resourceCenter.pending,6);
        assert.equal((await request('GET','/api/v1/selection-snapshots/'+saved.id)).items.length,6);
      }finally{methods.inspectObject=inspect;}
      await query("UPDATE selection_snapshot_items SET archive_status='missing' WHERE snapshot_id IN(SELECT id FROM selection_snapshots WHERE workspace_id=$1) AND product_id=ANY($2::uuid[]) AND archive_status='pending'",[workspace,ids]);
    });
    await t.test('abandoned leases stop at three attempts and require an explicit retry',async()=>{
      const saved=await snapshot([await product('https://p.byteimg.com/crashed.png')]);
      await query("UPDATE selection_snapshot_items SET archive_attempts=3,archive_lease=$2,archive_lease_until=now()-interval '1 second' WHERE snapshot_id=$1",[saved.id,randomUUID()]);
      assert.equal(await processSnapshotImageArchive(async()=>{throw Error('must not execute');}),false);
      assert.equal((await request('GET','/api/v1/selection-snapshots/'+saved.id)).items[0].archiveStatus,'failed');
    });
  } finally {
    await app.close();Object.assign(methods,original);await dispose();
  }
});
