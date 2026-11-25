import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {getObjectStorage} from '../apps/server/src/infrastructure/storage.ts';
import {originalSpeechCache} from '../apps/server/src/modules/original-speech-cache.ts';

test('durable speech cache isolates workspaces, survives retry identities and fails closed on storage damage or movement',{
  skip:!process.env.DATABASE_URL,timeout:60000,
},async()=>{
  const dispose=await billingTestDatabase();
  const storage=getObjectStorage(),saved={putObject:storage.putObject,readObject:storage.readObject};
  const objects=new Map<string,Buffer>();
  storage.putObject=async p=>{const bytes=Buffer.from(p.body);objects.set(p.objectKey,bytes);return {bucket:storage.defaultBucket,objectKey:p.objectKey,byteSize:bytes.length};};
  storage.readObject=async(_bucket,key)=>{const bytes=objects.get(key);if(!bytes)throw Error('Missing cached speech');return bytes;};
  const wav=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=1','-ar','24000','-f','wav','pipe:1'],{windowsHide:true});
  let calls=0,fail=false;
  const provider=createServer(async(req,res)=>{for await(const _ of req){}calls++;if(fail){res.statusCode=500;res.end();}else{res.setHeader('Content-Type','audio/wav');res.end(wav);}});
  await new Promise<void>(r=>provider.listen(0,'127.0.0.1',r));
  const [org,workspace,other,task,retry]=Array.from({length:5},()=>randomUUID());
  const config={configId:'fixture',baseUrl:'http://127.0.0.1:'+(provider.address() as {port:number}).port,apiKey:'fixture',speechModel:'fixture',voice:'one',transcriptionModel:'fixture'};
  const input={workspaceId:workspace,taskId:task,config,language:'zh-CN',onProgress:async()=>{}};
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Speech fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Speech fixture')",[id,org]);
    for(const id of [task,retry])await query("INSERT INTO generation_tasks(id,workspace_id,task_type,idempotency_key) VALUES($1::uuid,$2,'batch-fission',$3)",[id,workspace,id]);
    const cache=await originalSpeechCache(input);
    const first=await cache.prepare('保留声音',5);assert.ok(Math.abs(first.durationSeconds-1)<0.002);
    await cache.prepare('保留声音',5);assert.equal(calls,1);
    const resumed=await originalSpeechCache({...input,taskId:retry,cacheTaskId:task});
    assert.deepEqual((await resumed.prepare('保留声音',5)).bytes,first.bytes);assert.equal(calls,1,'a retry task reuses the original paid audio');
    await assert.rejects(()=>originalSpeechCache({...input,workspaceId:other}),/不属于当前工作区/);
    await assert.rejects(()=>cache.read('从未合成',5),{code:'ORIGINAL_SPEECH_CACHE_INVALID'});assert.equal(calls,1);
    await cache.prepare('新文本',5);assert.equal(calls,2,'changed dependencies get distinct audio');
    const rows=(await query("SELECT id,object_key FROM assets WHERE workspace_id=$1 AND metadata->>'kind'='ai-original-speech' ORDER BY created_at",[workspace]))!.rows;
    const key=rows[0].object_key,original=objects.get(key)!;
    objects.set(key,Buffer.from(original));objects.get(key)![44]^=1;
    await assert.rejects(()=>cache.prepare('保留声音',5),{code:'ORIGINAL_SPEECH_CACHE_INVALID'});assert.equal(calls,2);
    objects.set(key,original);
    await query("UPDATE assets SET bucket='moved-fixture' WHERE id=$1",[rows[0].id]);
    await assert.rejects(()=>cache.prepare('保留声音',5),{code:'ORIGINAL_SPEECH_CACHE_INVALID'});assert.equal(calls,2,'storage changes must never authorize fresh synthesis');
    fail=true;await assert.rejects(()=>cache.prepare('结果不明',5));assert.equal(calls,3);
    await assert.rejects(()=>resumed.prepare('结果不明',5),{code:'ORIGINAL_SPEECH_SUBMISSION_UNCERTAIN'});assert.equal(calls,3);
    await query('UPDATE assets SET deleted_at=now() WHERE id=$1',[rows[1].id]);
    await assert.rejects(()=>cache.prepare('新文本',5),{code:'ORIGINAL_SPEECH_CACHE_INVALID'});assert.equal(calls,3,'deleted cache records also protect against repeated spending');
  }finally{
    provider.closeAllConnections();await new Promise<void>(r=>provider.close(()=>r()));Object.assign(storage,saved);await dispose();
  }
});
