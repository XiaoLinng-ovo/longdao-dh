import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {verifyNativeSpeech} from '../apps/server/src/infrastructure/native-transcript-verification.ts';
import {assertNativeTranscript} from '../apps/server/src/infrastructure/original-execution.ts';

test('native transcript receipts bind exact media, saved script and recognizer configuration', {skip:!process.env.DATABASE_URL},async t=>{
  const dispose=await billingTestDatabase();
  try {
    const org=randomUUID(), workspace=randomUUID(), asset=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Receipt fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Receipt fixture')",[workspace,org]);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture','clip','video','video/mp4',128,'ready',$3::jsonb)",[asset,workspace,JSON.stringify({unrelated:'preserved'})]);
    let calls=0;
    t.mock.method(globalThis,'fetch',async()=>{
      calls++;
      return Response.json({language:'zh',segments:[{start:0,end:2,text:'售价199元',avg_logprob:-0.1,no_speech_prob:0.01}]});
    });
    const config={baseUrl:'https://offline.invalid',apiKey:'fixture',configId:'fixture',transcriptionModel:'fixture-asr',speechModel:'unused',voice:'unused'};
    const context={workspaceId:workspace,assetId:asset,expected:'售价199元'};
    const run=(audio=Buffer.from('audio'),seconds=4,cfg=config,ctx=context)=>verifyNativeSpeech(cfg,audio,seconds,ctx);
    const result=await run(); assert.equal(calls,1);
    assert.deepEqual(await run(),result); assert.equal(calls,1,'exact evidence is reused');
    const metadata=(await query('SELECT metadata FROM assets WHERE id=$1',[asset]))!.rows[0].metadata;
    assert.equal(metadata.unrelated,'preserved'); assert.equal(metadata.nativeTranscriptReceipt.verdict,'passed');
    await run(Buffer.from('changed')); assert.equal(calls,2,'audio change invalidates');
    await run(Buffer.from('changed'),5); assert.equal(calls,3,'duration change invalidates');
    await run(Buffer.from('changed'),5,{...config,transcriptionModel:'new-model'}); assert.equal(calls,4,'model change invalidates');
    await run(Buffer.from('changed'),5,{...config,apiKey:'rotated'}); assert.equal(calls,5,'credentials change invalidates');
    const mismatch={...context,expected:'售价19.9元'};
    const rejected=await run(Buffer.from('audio'),4,config,mismatch); assert.equal(calls,6,'saved script change invalidates');
    assert.throws(()=>assertNativeTranscript(mismatch.expected,rejected.text));
    await run(Buffer.from('audio'),4,config,mismatch); assert.equal(calls,6,'deterministic mismatch is not endlessly recognized');
    await query("UPDATE assets SET metadata=jsonb_set(metadata,'{nativeTranscriptReceipt,transcript}','null'::jsonb) WHERE id=$1",[asset]);
    await run(Buffer.from('audio'),4,config,mismatch); assert.equal(calls,7,'malformed evidence never bypasses revalidation');
  }finally{await dispose();}
});
