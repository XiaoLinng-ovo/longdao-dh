import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import sharp from 'sharp';
import {buildApp} from '../apps/server/src/app.js';
import {query,withTransaction} from '../apps/server/src/infrastructure/postgres.js';
import {createSession} from '../apps/server/src/infrastructure/session.js';
import {S3CompatibleStorage} from '../apps/server/src/infrastructure/storage.js';
import {archiveAsset,archiveCompletedGeneration} from '../apps/server/src/modules/resource-center-service.js';
import {indexVideoAsset,readVideoCover} from '../apps/server/src/modules/resource-video-presentation.js';
import {billingTestDatabase} from './billing-test-database.mts';

test('video resources: verified dedup, covers, lineage and private management',{timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const originals={inspect:S3CompatibleStorage.prototype.inspectObject,read:S3CompatibleStorage.prototype.readObject,put:S3CompatibleStorage.prototype.putObject,delete:S3CompatibleStorage.prototype.deleteObject,check:S3CompatibleStorage.prototype.checkObject};
  const objects=new Map<string,Buffer>();let reads=0,writes=0,offline=false;
  S3CompatibleStorage.prototype.inspectObject=async(_bucket,key)=>{if(offline)throw Error('offline');const value=objects.get(key);return value?{byteSize:value.length}:null;};
  S3CompatibleStorage.prototype.checkObject=async(_bucket,key)=>objects.has(key);
  S3CompatibleStorage.prototype.readObject=async(_bucket,key)=>{reads++;const bytes=objects.get(key);if(!bytes)throw Error('missing');return bytes;};
  S3CompatibleStorage.prototype.putObject=async function(input){writes++;objects.set(input.objectKey,Buffer.from(input.body));return {bucket:input.bucket??this.defaultBucket,objectKey:input.objectKey,byteSize:Buffer.byteLength(input.body)};};
  S3CompatibleStorage.prototype.deleteObject=async(_bucket,key)=>objects.delete(key);
  const org=randomUUID(),ws=randomUUID(),user=randomUUID(),peer=randomUUID();let token='',peerToken='';
  const bytes=await readFile(new URL('../demo/assets/videos/bottle-1.mp4',import.meta.url));
  const otherBytes=await readFile(new URL('../demo/assets/videos/bottle-2.mp4',import.meta.url));
  const png=await sharp({create:{width:96,height:160,channels:3,background:'#c13b51'}}).png().toBuffer();
  const request=async(method:string,url:string,payload?:unknown,auth=token)=>app.inject({method:method as 'POST',url,headers:{authorization:'Bearer '+auth,'content-type':'application/json'},...(payload===undefined?{}:{payload:JSON.stringify(payload)})});
  const list=async(extra='')=>{const r=await request('GET','/api/v1/resource-center/items?category=video'+extra);assert.equal(r.statusCode,200,r.body);return r.json().data;};
  const asset=async(data=bytes,metadata:Record<string,unknown>={})=>{
    const id=randomUUID(),key=ws+'/uploads/'+id+'.mp4';objects.set(key,data);
    await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,checksum,metadata)
      VALUES($1,$2,'fixture',$3,'video','video/mp4',$4,'ready','untrusted-checksum',$5::jsonb)`,[id,ws,key,data.length,JSON.stringify(metadata)]);
    const resource=await withTransaction(c=>archiveAsset(c,{workspaceId:ws,userId:user,type:'upload',sourceId:id},id));return {id,key,resource};
  };
  try{
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Video repair test']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[ws,org,'Video workspace']);
    for(const id of [user,peer]){
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@test.invalid','tester']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[id,ws]);
      const session=await createSession(id,ws);if(id===user)token=session.token;else peerToken=session.token;
    }
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,user]);
    const a=await asset(),b=await asset(),different=await asset(otherBytes);let group:any;
    await t.test('dry run is read-only; identical content groups, same titles and forged hashes do not',async()=>{
      await indexVideoAsset(ws,a.id,false);assert.equal((await query('SELECT count(*)::int n FROM video_fingerprints'))!.rows[0].n,0);
      for(const row of [a,b,different])await indexVideoAsset(ws,row.id);
      const data=await list();assert.equal(data.total,2);group=data.items.find((i:any)=>i.duplicateCount===2);assert.ok(group);
      assert.deepEqual(new Set(group.assetIds),new Set([a.id,b.id]));assert.equal(group.sources.length,2);
      const summary=await request('GET','/api/v1/resource-center/summary');assert.equal(summary.json().data.categories.video,2);
      const first=await list('&pageSize=1'),next=await list('&pageSize=1&cursor='+first.pageInfo.nextCursor);assert.notEqual(first.items[0].id,next.items[0].id);
    });
    await t.test('lazy covers decode real frames, coalesce concurrent work and remain reusable',async()=>{
      const before=writes,results=await Promise.all([readVideoCover(ws,a.id),readVideoCover(ws,a.id)]);
      assert.equal(writes,before+1);assert.ok((await sharp(results[0].bytes).metadata()).width);
      const again=await request('GET',group.coverUrl);assert.equal(again.statusCode,200,again.body);assert.ok(again.headers['content-type']?.startsWith('image/'));
      assert.equal(writes,before+1);
      assert.equal((await request('GET',group.coverUrl,undefined,peerToken)).statusCode,404);
      assert.equal((await app.inject({method:'GET',url:group.coverUrl})).statusCode,401);
    });
    await t.test('rename/hide/restore affect all duplicates without touching peer state or source files',async()=>{
      await withTransaction(c=>archiveAsset(c,{workspaceId:ws,userId:peer,type:'manual',sourceId:b.id},b.id));
      assert.equal((await request('PATCH','/api/v1/resource-center/items/'+group.id,{title:'重命名视频'})).statusCode,200);
      assert.equal((await list()).items.find((i:any)=>i.id===group.id).title,'重命名视频');
      const hidden=await request('POST','/api/v1/resource-center/manage',{ids:[group.id],action:'hide'});assert.equal(hidden.statusCode,200,hidden.body);
      assert.equal((await list()).total,1);assert.equal((await list('&visibility=hidden')).total,1);
      assert.equal((await request('GET','/api/v1/resource-center/items?category=video',undefined,peerToken)).json().data.total,1);
      await request('POST','/api/v1/resource-center/manage',{ids:[group.id],action:'restore'});assert.equal((await list()).total,2);
      assert.ok(objects.has(a.key)&&objects.has(b.key));
    });
    await t.test('AI legacy posters become real thumbnail assets; identical task outputs retain all provenance',async()=>{
      const output=await asset(bytes),output2=await asset(bytes);let taskIds:string[]=[];
      for(const row of [output,output2]){
        await indexVideoAsset(ws,row.id);
        const task=randomUUID();taskIds.push(task);
        await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,parameters,output_asset_id,idempotency_key)
          VALUES($1::uuid,$2,$3,'product-video','succeeded','{}'::jsonb,$4,$1::text)`,[task,ws,user,row.id]);
        await withTransaction(c=>archiveCompletedGeneration(c,ws,task));
        await indexVideoAsset(ws,row.id);
      }
      const posterKey=output.key+'.poster.png';objects.set(posterKey,png);
      await query("UPDATE assets SET metadata=jsonb_build_object('posterObjectKey',$2::text) WHERE id=$1",[output.id,posterKey]);
      const oldReads=reads,cover=await readVideoCover(ws,output.id);assert.equal(cover.mimeType,'image/png');assert.equal(reads,oldReads+1);
      const rows=(await request('GET','/api/v1/resource-center/items?category=ai-video')).json().data;
      assert.equal(rows.total,1);assert.equal(rows.items[0].duplicateCount,2);
      for(const task of taskIds){const r=await request('GET','/api/v1/resource-center/generation/'+task);assert.equal(r.statusCode,200,r.body);assert.equal(r.json().data.items.length,1);}
      assert.equal((await list()).total,2);
    });
    await t.test('missing/corrupt originals and storage outages never publish fake covers',async()=>{
      const missing=await asset();objects.delete(missing.key);
      await assert.rejects(readVideoCover(ws,missing.id),(e:any)=>e.code==='ASSET_OBJECT_NOT_FOUND');
      await query(`INSERT INTO resource_object_checks(asset_id,workspace_id,bucket,object_key,expected_bytes,status,checked_at)
        VALUES($1,$2,'fixture',$3,$4,'missing',now())`,[missing.id,ws,missing.key,bytes.length]);
      const unavailable=(await list()).items.find((item:any)=>item.assetId===missing.id);
      assert.equal(unavailable.status,'unavailable');assert.equal(unavailable.coverUrl,null);
      const corrupt=await asset(Buffer.from('not-a-video'));await assert.rejects(readVideoCover(ws,corrupt.id));
      const offlineAsset=await asset();offline=true;await assert.rejects(readVideoCover(ws,offlineAsset.id),(e:any)=>e.code==='VIDEO_COVER_UNAVAILABLE');offline=false;
      assert.equal((await query('SELECT count(*)::int n FROM assets WHERE source_asset_id=ANY($1::uuid[])',[[missing.id,corrupt.id,offlineAsset.id]]))!.rows[0].n,0);
    });
    await t.test('upload registration hashes stored bytes, groups repeat uploads and retries idempotently',async()=>{
      const key=ws+'/uploads/api.mp4';objects.set(key,bytes);const attempt=randomUUID();
      const payload={bucket:process.env.STORAGE_BUCKET??'longdao-assets',objectKey:key,assetType:'video',mimeType:'video/mp4',byteSize:bytes.length,checksum:'untrusted'};
      const upload=()=>app.inject({method:'POST',url:'/api/v1/assets',headers:{authorization:'Bearer '+token,'x-upload-attempt-id':attempt},payload});
      const one=await upload();assert.equal(one.statusCode,201,one.body);const two=await upload();assert.equal(two.json().data.id,one.json().data.id);
      const after=await list();assert.equal(after.items.find((i:any)=>i.id===group.id).duplicateCount,3);
    });
  }finally{
    Object.assign(S3CompatibleStorage.prototype,{inspectObject:originals.inspect,readObject:originals.read,putObject:originals.put,deleteObject:originals.delete,checkObject:originals.check});
    await app.close();await dispose();
  }
});
