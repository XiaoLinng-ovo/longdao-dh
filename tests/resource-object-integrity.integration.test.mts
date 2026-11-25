import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { archiveAsset } from '../apps/server/src/modules/resource-center-service.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('personal resource object integrity',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const ws=randomUUID(),org=randomUUID(),owner=randomUUID(),peer=randomUUID(),reviewer=randomUUID();
  const tokens=new Map<string,string>(),assets:string[]=[];
  const original=S3CompatibleStorage.prototype.inspectObject;
  const responses=new Map<string,'present'|'missing'|'denied'|'network'|'mismatch'>();let calls=0;
  S3CompatibleStorage.prototype.inspectObject=async(_bucket,key)=>{
    calls++;const result=responses.get(key)??'present';
    if(result==='missing')return null;
    if(result==='denied')throw Object.assign(Error('SECRET_STORAGE'),{$metadata:{httpStatusCode:403}});
    if(result==='network')throw Error('SECRET_ENDPOINT');
    return {byteSize:result==='mismatch'?99:100};
  };
  const api=async(method:string,path:string,body?:unknown,user=owner,status=200)=>{
    const r=await app.inject({method:method as 'GET',url:'/api/v1/resource-center/'+path,headers:{authorization:'Bearer '+tokens.get(user)},...(body===undefined?{}:{payload:body})});
    assert.equal(r.statusCode,status,r.body);assert.ok(!r.body.includes('SECRET_'));return r.json().data;
  };
  try{
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Integrity QA']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[ws,org,'QA']);
    for(const [id,role] of [[owner,'brand_operator'],[peer,'brand_operator'],[reviewer,'reviewer']]){
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[id,id+'@fixture.invalid','QA']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,ws,role]);tokens.set(id,(await createSession(id,ws)).token);
    }
    for(const state of ['present','missing','denied','network','mismatch'] as const){
      const id=randomUUID();assets.push(id);responses.set(id,state);
      await query(`INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1::uuid,$2,'private-bucket',$1::text,'video','video/mp4',100,'ready')`,[id,ws]);
      await withTransaction(c=>archiveAsset(c,{workspaceId:ws,userId:owner,type:'upload',sourceId:id},id));
    }
    await t.test('reads do not probe storage or write checks, and hide private coordinates',async()=>{
      const before=(await query('SELECT count(*)::int AS n FROM audit_logs'))!.rows[0].n;
      const page=await api('GET','health/storage');assert.deepEqual(page.summary,[{status:'unchecked',count:5}]);assert.equal(page.items.length,5);assert.equal(calls,0);
      assert.ok(!JSON.stringify(page).includes('private-bucket'));assert.equal((await query('SELECT count(*)::int AS n FROM resource_object_checks'))!.rows[0].n,0);
      assert.equal((await query('SELECT count(*)::int AS n FROM audit_logs'))!.rows[0].n,before);
    });
    await t.test('classifies HEAD failures separately, persists diagnostics, disables only proven broken files',async()=>{
      const before=(await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n;
      const result=await api('POST','health/storage/check',{assetIds:assets});assert.equal(result.items.length,5);assert.deepEqual(result.failed,[]);
      assert.deepEqual(result.items.map((x:any)=>x.status).sort(),['present','missing','access-denied','unreachable','size-mismatch'].sort());
      const page=await api('GET','items?category=video');
      for(let i=0;i<assets.length;i++)assert.equal(page.items.find((x:any)=>x.assetId===assets[i]).status,[1,4].includes(i)?'unavailable':'ready');
      assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,before);
      assert.equal((await query('SELECT count(*)::int AS n FROM assets WHERE deleted_at IS NULL AND workspace_id=$1',[ws]))!.rows[0].n,5);
    });
    await t.test('cannot inspect other personal sources and read-only members cannot write',async()=>{
      const before=calls;assert.deepEqual((await api('GET','health/storage',undefined,peer)).items,[]);
      const result=await api('POST','health/storage/check',{assetIds:assets},peer);assert.equal(result.items.length,0);assert.equal(result.failed.length,5);assert.equal(calls,before);
      await api('POST','health/storage/check',{assetIds:[assets[0]]},reviewer,403);
      await api('POST','health/storage/check',{assetIds:[...assets,randomUUID()]},owner,400);
    });
    await t.test('rechecking restored bytes clears unavailability; changed coordinates invalidate old evidence',async()=>{
      responses.set(assets[1],'present');await api('POST','health/storage/check',{assetIds:[assets[1]]});
      let page=await api('GET','items?category=video');assert.equal(page.items.find((x:any)=>x.assetId===assets[1]).status,'ready');
      await query('UPDATE assets SET object_key=$2 WHERE id=$1',[assets[4],'new-object']);
      page=await api('GET','health/storage');assert.equal(page.items.find((x:any)=>x.id===assets[4]).status,'unchecked');
      const first=await api('GET','health/storage?pageSize=2');const second=await api('GET','health/storage?pageSize=2&after='+first.pageInfo.nextCursor);
      assert.equal(new Set([...first.items,...second.items].map(x=>x.id)).size,4);
    });
  }finally{S3CompatibleStorage.prototype.inspectObject=original;await app.close();await dispose();}
});
