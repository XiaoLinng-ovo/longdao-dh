import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {execFileSync} from 'node:child_process';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { S3CompatibleStorage } from '../apps/server/src/infrastructure/storage.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('upload registration retry is atomic, private and byte-verified',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),app=buildApp();app.log.level='silent';
  const ws=randomUUID(),org=randomUUID(),user=randomUUID(),peer=randomUUID(),id=randomUUID();const tokens=new Map<string,string>();
  const media=(seconds:number)=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=green:s=64x64:r=1','-t',String(seconds),'-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:30000,maxBuffer:4*1024*1024});
  const valid=media(2);
  const original=S3CompatibleStorage.prototype.inspectObject,originalHead=S3CompatibleStorage.prototype.headObject,originalRead=S3CompatibleStorage.prototype.readObject;let heads=0,size=valid.length,bytes=valid;
  S3CompatibleStorage.prototype.readObject=async()=>bytes;
  S3CompatibleStorage.prototype.headObject=async()=>true;
  S3CompatibleStorage.prototype.inspectObject=async()=>{heads++;return {byteSize:size};};
  const body={storageProvider:process.env.STORAGE_PROVIDER==='minio'?'minio':'s3',bucket:process.env.STORAGE_BUCKET??'longdao-assets',objectKey:ws+'/uploads/'+id+'.mp4',assetType:'video',mimeType:'video/mp4',byteSize:valid.length,durationSeconds:1,width:1,height:1,checksum:'untrusted-client-checksum'};
  const api=async(path:string,payload:unknown,attempt=id,actor=user)=>app.inject({method:'POST',url:'/api/v1/'+path,headers:{authorization:'Bearer '+tokens.get(actor),'x-upload-attempt-id':attempt},payload});
  try{
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Upload QA']);await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[ws,org,'QA']);
    for(const actor of [user,peer]){await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[actor,actor+'@fixture.invalid','QA']);await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[actor,ws]);tokens.set(actor,(await createSession(actor,ws)).token);}
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,user]);
    let assetId='';
    await t.test('malformed and over-600-second direct uploads fail before ready assets, receipts or model calls',async st=>{
      let calls=0;st.mock.method(globalThis,'fetch',async()=>{calls++;throw new Error('External requests forbidden');});
      for(const source of [Buffer.from('not a video'),valid.subarray(0,Math.floor(valid.length/2)),media(601)]){
        bytes=source;size=source.length;const attempt=randomUUID();
        const response=await api('assets',{...body,objectKey:ws+'/uploads/'+attempt+'.mp4',byteSize:size},attempt);
        assert.equal(response.statusCode,400,response.body);assert.equal(response.json().error.code,'VIDEO_MEDIA_INVALID');
      }
      for(const table of ['assets','resource_upload_attempts','generation_tasks'])assert.equal((await query('SELECT 1 FROM '+table+' WHERE workspace_id=$1',[ws]))!.rowCount,0);
      assert.equal(calls,0);bytes=valid;size=valid.length;
    });
    await t.test('concurrent identical registration commits one asset, source, audit and receipt',async()=>{
      const responses=await Promise.all([api('assets',body),api('assets',body),api('assets',body)]);for(const response of responses)assert.equal(response.statusCode,201,response.body);assetId=responses[0].json().data.id;assert.ok(assetId);assert.ok(responses.every(response=>response.json().data.id===assetId));
      assert.equal(Number(responses[0].json().data.durationSeconds),2);assert.equal(responses[0].json().data.width,64);assert.equal(responses[0].json().data.height,64);assert.notEqual(responses[0].json().data.checksum,body.checksum);
      for(const table of ['assets','resource_item_sources','resource_upload_attempts'])assert.equal((await query('SELECT count(*)::int AS n FROM '+table+' WHERE workspace_id=$1',[ws]))!.rows[0].n,1);
      assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE workspace_id=$1 AND action='asset.create'",[ws]))!.rows[0].n,1);
      const before=heads;assert.equal((await api('assets',body)).statusCode,201);assert.equal(heads,before);assert.equal((await api('assets',{...body,byteSize:99})).statusCode,409);
    });
    await t.test('an incomplete object never creates a ready asset or commits an attempt',async()=>{
      size=valid.length-1;const attempt=randomUUID();assert.equal((await api('assets',{...body,objectKey:ws+'/uploads/'+attempt+'.mp4'},attempt)).statusCode,409);size=valid.length;assert.equal((await query('SELECT count(*)::int AS n FROM resource_upload_attempts WHERE workspace_id=$1',[ws]))!.rows[0].n,1);
    });
    await t.test('material registration is independently idempotent, including lost-response retries',async()=>{
      const material={assetId,title:'QA video',sourcePlatform:'本地上传',durationSeconds:99};const responses=await Promise.all([api('video-materials',material),api('video-materials',material)]);for(const response of responses)assert.equal(response.statusCode,201,response.body);assert.equal(responses[0].json().data.id,responses[1].json().data.id);assert.equal(responses[0].json().data.durationSeconds,2);
      assert.equal((await query('SELECT count(*)::int AS n FROM video_materials WHERE workspace_id=$1',[ws]))!.rows[0].n,1);assert.equal((await api('video-materials',{...material,title:'Changed'})).statusCode,409);
    });
    await t.test('receipts cannot replay across users or unauthenticated requests',async()=>{
      const response=await api('assets',{...body,objectKey:ws+'/uploads/peer.mp4'},id,peer);assert.equal(response.statusCode,201,response.body);assert.notEqual(response.json().data.id,assetId);assert.equal((await app.inject({method:'POST',url:'/api/v1/assets',payload:body})).statusCode,401);
    });
    await t.test('exactly 600 seconds is accepted without trusting the declared one-second duration',async()=>{
      bytes=media(600);size=bytes.length;const attempt=randomUUID();
      const response=await api('assets',{...body,objectKey:ws+'/uploads/'+attempt+'.mp4',byteSize:size},attempt);
      assert.equal(response.statusCode,201,response.body);assert.equal(Number(response.json().data.durationSeconds),600);
      bytes=valid;size=valid.length;
    });
    await t.test('missing validator rejects new registration but historical receipt replay remains available',async()=>{
      const originalProbe=process.env.FFPROBE_PATH;process.env.FFPROBE_PATH='missing-fixture-ffprobe-6f9e.exe';
      try{
        const before=heads;const replay=await api('assets',body);assert.equal(replay.statusCode,201,replay.body);assert.equal(replay.json().data.id,assetId);assert.equal(heads,before);
        const attempt=randomUUID(),response=await api('assets',{...body,objectKey:ws+'/uploads/'+attempt+'.mp4'},attempt);
        assert.equal(response.statusCode,503,response.body);assert.equal(response.json().error.code,'VIDEO_TOOL_UNAVAILABLE');
        assert.equal((await query('SELECT 1 FROM resource_upload_attempts WHERE workspace_id=$1 AND attempt_id=$2',[ws,attempt]))!.rowCount,0);
      }finally{if(originalProbe===undefined)delete process.env.FFPROBE_PATH;else process.env.FFPROBE_PATH=originalProbe;}
    });
  }finally{S3CompatibleStorage.prototype.inspectObject=original;S3CompatibleStorage.prototype.headObject=originalHead;S3CompatibleStorage.prototype.readObject=originalRead;await app.close();await dispose();}
});
