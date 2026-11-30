import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {getObjectStorage} from '../apps/server/src/infrastructure/storage.ts';
import {prepareVideoFrameAnalysis} from '../apps/server/src/modules/video-frame-analysis.ts';

test('low-fps recovery stores original-bound sampling receipts and reuses only scoped intact assets',{
  skip:!process.env.DATABASE_URL,timeout:60000,
},async t=>{
  const dispose=await billingTestDatabase();
  const storage=getObjectStorage(),objects=new Map<string,Buffer>();let writes=0;
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('No external HTTP permitted');});
  t.mock.method(storage,'isConfigured',()=>true);
  t.mock.method(storage,'readObject',async(_bucket,key)=>{const bytes=objects.get(key);assert.ok(bytes);return bytes;});
  t.mock.method(storage,'putObject',async p=>{const bytes=Buffer.from(p.body);objects.set(p.objectKey,bytes);writes++;return{bucket:'fixture',objectKey:p.objectKey,byteSize:bytes.length};});
  t.mock.method(storage,'deleteObject',async(_bucket,key)=>{objects.delete(key);});
  const organization=randomUUID(),workspace=randomUUID(),other=randomUUID(),asset=randomUUID(),video=randomUUID(),task=randomUUID();
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Sampling fixture')",[organization]);
    for(const id of[workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Sampling fixture')",[id,organization]);
    const bytes=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=64x64:rate=1:duration=4',
      '-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true,timeout:15000,maxBuffer:4*1024*1024});
    const key=workspace+'/source.mp4';objects.set(key,bytes);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'video','video/mp4',$4,'ready')",[asset,workspace,key,bytes.length]);
    await query("INSERT INTO video_materials(id,workspace_id,asset_id,title) VALUES($1,$2,$3,'Sampling fixture')",[video,workspace,asset]);
    const first=await prepareVideoFrameAnalysis(workspace,task,video,true,undefined,true,2,true);
    assert.equal(first.framesReused,false);assert.equal(first.evidence.frameSampling?.sourceSha256,createHash('sha256').update(bytes).digest('hex'));
    const count=writes;assert.ok(count>0);
    const stored=(await query<any>("SELECT metadata FROM assets WHERE workspace_id=$1 AND metadata->>'kind'='analysis-frame'",[workspace]))!.rows;
    assert.equal(stored.length,count);assert.ok(stored.every(row=>row.metadata.frameSampling.sourceSha256===first.evidence.frameSampling!.sourceSha256));
    const restored=await prepareVideoFrameAnalysis(workspace,task,video,true,first.evidence,true,2,true);
    assert.equal(restored.framesReused,true);assert.equal(writes,count);assert.deepEqual(restored.visualFrames,first.visualFrames);assert.deepEqual(restored.evidence.frameSampling,first.evidence.frameSampling);
    await assert.rejects(()=>prepareVideoFrameAnalysis(other,task,video,true,first.evidence,true,2,true),/原视频文件/);assert.equal(writes,count);
    const tampered={...first.evidence,frameSampling:{...first.evidence.frameSampling,sourceSha256:'b'.repeat(64)}};
    const recovered=await prepareVideoFrameAnalysis(workspace,task,video,true,tampered,true,2,true);
    assert.equal(recovered.framesReused,false);assert.equal(writes,count*2);assert.deepEqual(recovered.evidence.frameSampling,first.evidence.frameSampling);
    const missingReceipt=await prepareVideoFrameAnalysis(workspace,task,video,true,{...first.evidence,frameSampling:undefined},true,2,true);
    assert.equal(missingReceipt.framesReused,false);assert.equal(writes,count*3);assert.deepEqual(missingReceipt.evidence.frameSampling,first.evidence.frameSampling);
    assert.equal((await query('SELECT 1 FROM billing_ledger'))!.rowCount,0);
  }finally{await dispose();}
});
