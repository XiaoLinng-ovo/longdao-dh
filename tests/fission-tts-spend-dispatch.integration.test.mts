import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {withGenerationExecution} from '../apps/server/src/infrastructure/generation-execution.ts';
import {getObjectStorage} from '../apps/server/src/infrastructure/storage.ts';
import {speechConfig,synthesizeSpeech} from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import {originalSpeechCache} from '../apps/server/src/modules/original-speech-cache.ts';
import {originalSpeechFingerprint} from '../apps/server/src/infrastructure/original-speech.ts';
import {authorizeFissionSpendAccount,authorizeFissionTaskBudget} from '../apps/server/src/modules/fission-spend-commitments.ts';
import {authorizeFissionSpeechSpend,readFissionSpeechSourceBinding} from '../apps/server/src/modules/fission-speech-spend-dispatch.ts';

test('actual speech cache binds new paid synthesis while preserving historical audio and uncertain claims',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),admin=randomUUID();
  const storage=getObjectStorage(),objects=new Map<string,Buffer>(),origin='https://tts-cash.fixture.invalid',hash='a'.repeat(64);
  const wav=execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=1','-ar','24000','-f','wav','pipe:1'],{windowsHide:true,timeout:20000});
  t.mock.method(storage,'putObject',async(p:Parameters<typeof storage.putObject>[0])=>{const bytes=Buffer.from(p.body);objects.set(p.objectKey,bytes);return {bucket:storage.defaultBucket,objectKey:p.objectKey,byteSize:bytes.length};});
  t.mock.method(storage,'readObject',async(_bucket:string,key:string)=>{const bytes=objects.get(key);assert.ok(bytes);return bytes;});
  let posts=0,mode='success',observe:(()=>Promise<void>)|undefined;
  t.mock.method(globalThis,'fetch',async(url:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    assert.equal(String(url),origin+'/v1/audio/speech');assert.equal(init?.method,'POST');posts++;await observe?.();
    const body=JSON.parse(String(init?.body));assert.equal(body.model,'fixture-tts');assert.equal(body.voice,'fixture-voice');
    if(mode==='disconnect')throw new TypeError('fixture lost response');
    if(mode==='stream')return new Response(new ReadableStream({pull(c){c.error(new Error('fixture incomplete WAV'));}}));
    if(mode!=='success')return Response.json({error:'fixture refusal'},{status:Number(mode)});
    return new Response(new Uint8Array(wav),{headers:{'x-request-id':'tts-fixture-'+posts}});
  });
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'TTS cash fixture')",[org]);
    for(const id of [workspace,sibling])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[admin,admin+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[admin,workspace]);
    await query("INSERT INTO enterprise_speech_policies(organization_id,asr_seconds,ocr_seconds,tts_characters) VALUES($1,1000,1000,10000)",[org]);
    await query("INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,voice,enabled) VALUES('speech',$1,'fixture-key','fixture-tts','fixture-voice',true) ON CONFLICT(capability) DO UPDATE SET base_url=excluded.base_url,api_key=excluded.api_key,model=excluded.model,voice=excluded.voice,enabled=true,source_config_id=null,updated_at=now()",[origin]);
    const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'100',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:hash,enabled:true});
    const fixture=async(limit='0.5')=>{
      const taskId=randomUUID(),token=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token,created_by) VALUES($1,$2,'product-video','running',$3,'{}',$4,$5)",[taskId,workspace,randomUUID(),token,admin]);
      await authorizeFissionTaskBudget({workspaceId:workspace,taskId,actorId:admin,accountId:account.id,limit,evidenceSha256:hash});
      const config=await speechConfig(workspace,'speech'),input={workspaceId:workspace,taskId,config,language:'zh-CN',onProgress:async()=>{}};
      const cache=await originalSpeechCache(input);
      return {taskId,token,config,input,cache};
    };
    type Fixture=Awaited<ReturnType<typeof fixture>>;
    const grant=async(f:Fixture,extra:Partial<Parameters<typeof authorizeFissionSpeechSpend>[0]>={})=>authorizeFissionSpeechSpend({workspaceId:workspace,taskId:f.taskId,actorId:admin,stage:'speech',requestModel:'fixture-tts',...await readFissionSpeechSourceBinding('speech'),maxRequestUnits:1200,maxRequestAmount:'0.2',costBasisSha256:'b'.repeat(64),supplierAccountSha256:'c'.repeat(64),validUntil:new Date(Date.now()+3600000).toISOString(),...extra});
    const run=(f:Fixture,text='保留原有配音缓存')=>withGenerationExecution(f.token,()=>f.cache.prepare(text,5));
    const rows=async(f:Fixture)=>(await query('SELECT * FROM fission_spend_commitments WHERE task_id=$1',[f.taskId]))!.rows;
    await t.test('missing grant is known not dispatched and can resume the same pending asset after explicit authorization',async()=>{
      const f=await fixture(),before=posts;await assert.rejects(run(f),{code:'FISSION_SPEND_SPEECH_AUTHORIZATION_REQUIRED'});assert.equal(posts,before);
      const pending=(await query("SELECT id,metadata FROM assets WHERE metadata->>'speechDispatchTaskId'=$1",[f.taskId]))!.rows;assert.equal(pending.length,1);assert.equal(pending[0].metadata.speechNotDispatched,true);
      await grant(f);observe=async()=>{const held=await rows(f);assert.equal(held.length,1);assert.equal(held[0].status,'dispatching');assert.equal(Number(held[0].reserved_amount),.2);};
      try{assert.ok(Math.abs((await run(f)).durationSeconds-1)<.002);}finally{observe=undefined;}
      assert.equal(posts-before,1);const row=(await rows(f))[0];assert.equal(row.stage,'speech');assert.match(row.provider_request_id,/^tts-fixture-/);assert.equal(row.status,'dispatching');
      assert.equal((await query("SELECT id FROM assets WHERE metadata->>'speechDispatchTaskId'=$1",[f.taskId]))!.rows[0].id,pending[0].id);
      await run(f);assert.equal(posts-before,1);
    });
    await t.test('fake cache keys, changed text and foreign workspace never authorize synthesis',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      const direct=(text:string,key:string,config=f.config)=>withGenerationExecution(f.token,()=>synthesizeSpeech(config,text,undefined,{requestKey:key}));
      await assert.rejects(direct('伪造缓存','e'.repeat(64)),{code:'FISSION_SPEND_SPEECH_JOURNAL_REQUIRED'});
      await assert.rejects(direct('伪造缓存','e'.repeat(64),{...f.config,workspaceId:sibling}),{code:'FISSION_SPEND_SPEECH_JOURNAL_REQUIRED'});
      const text='冻结文本',key=originalSpeechFingerprint(f.config,text,'zh-CN',5);
      await query("INSERT INTO assets(workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,$3,$4,'audio','audio/wav',0,'pending',$5::jsonb)",[workspace,storage.storageProvider,storage.defaultBucket,'fixture/'+randomUUID(),JSON.stringify({kind:'ai-original-speech',generationTaskId:f.taskId,speechDispatchTaskId:f.taskId,fingerprint:key,language:'zh-CN',targetSeconds:5})]);
      await assert.rejects(direct('换成文本',key),{code:'FISSION_SPEND_SPEECH_JOURNAL_REQUIRED'});assert.equal(posts,before);assert.deepEqual(await rows(f),[]);
    });
    await t.test('voice or source changes refuse before POST instead of silently using another declaration',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      await query("UPDATE platform_ai_capabilities SET voice='changed-voice' WHERE capability='speech'");
      try{await assert.rejects(run(f),{code:'FISSION_SPEND_SPEECH_SOURCE_CHANGED'});assert.equal(posts,before);}finally{await query("UPDATE platform_ai_capabilities SET voice='fixture-voice' WHERE capability='speech'");}
    });
    await t.test('declared character ceiling and task allowance are enforced before dispatch',async()=>{
      const f=await fixture();await grant(f,{maxRequestUnits:2});const before=posts;await assert.rejects(run(f),{code:'FISSION_SPEND_SPEECH_UNITS_UNAUTHORIZED'});
      const poor=await fixture('0.1');await grant(poor);await assert.rejects(run(poor));assert.equal(posts,before);assert.deepEqual(await rows(poor),[]);
    });
    await t.test('same-owner parallel cache preparation cannot duplicate a paid POST',async()=>{
      const f=await fixture();await grant(f);const before=posts;let enter!:()=>void,release!:()=>void;
      const entered=new Promise<void>(resolve=>{enter=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});observe=async()=>{enter();await gate;};
      const first=run(f);
      try{await entered;await assert.rejects(run(f),{code:'ORIGINAL_SPEECH_SUBMISSION_UNCERTAIN'});}finally{observe=undefined;release();}
      await first;assert.equal(posts-before,1);
    });
    await t.test('two different speech requests competing for the last task allowance admit only one POST',async()=>{
      const f=await fixture('0.3');await grant(f);const before=posts;
      const result=await Promise.allSettled([run(f,'第一个镜头口播'),run(f,'第二个镜头口播')]);
      assert.equal(result.filter(item=>item.status==='fulfilled').length,1);assert.equal(result.filter(item=>item.status==='rejected').length,1);
      assert.equal(posts-before,1);assert.equal((await rows(f)).length,1);
    });
    for(const failure of ['400','429','503','disconnect','stream'])await t.test(failure+' preserves unknown exposure and prevents automatic re-synthesis',async()=>{
      const f=await fixture();await grant(f);const before=posts;mode=failure;
      try{await assert.rejects(run(f));}finally{mode='success';}
      assert.equal(posts-before,1);assert.equal((await rows(f))[0].status,'unknown-execution');
      await assert.rejects(run(f),{code:'ORIGINAL_SPEECH_SUBMISSION_UNCERTAIN'});assert.equal(posts-before,1);
    });
    await t.test('account closure still allows ready audio reuse by a replacement task with no new grant',async()=>{
      const original=await fixture();await grant(original);const speech=await run(original),before=posts;
      const replacement=await fixture();replacement.cache=await originalSpeechCache({...replacement.input,cacheTaskId:original.taskId});
      const fresh=await fixture();await grant(fresh);
      await query('UPDATE fission_spend_accounts SET accept_reservations=false WHERE id=$1',[account.id]);
      assert.deepEqual((await run(replacement)).bytes,speech.bytes);assert.equal(posts,before);assert.deepEqual(await rows(replacement),[]);
      await assert.rejects(run(fresh));assert.equal(posts,before);
    });
    assert.equal((await query('SELECT 1 FROM billing_ledger'))!.rowCount,0);
  }finally{await dispose();}
});
