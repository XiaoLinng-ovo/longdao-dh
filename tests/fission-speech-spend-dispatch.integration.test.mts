import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Client} from 'pg';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {withGenerationExecution} from '../apps/server/src/infrastructure/generation-execution.ts';
import {referenceSpeechRequestKey} from '../apps/server/src/infrastructure/reference-speech-request-key.ts';
import {beginReferenceRun,claimReferenceChunk} from '../apps/server/src/modules/reference-analysis-runtime.ts';
import {authorizeFissionSpendAccount,authorizeFissionTaskBudget} from '../apps/server/src/modules/fission-spend-commitments.ts';
import {authorizeFissionSpeechSpend,readFissionSpeechSourceBinding,FissionSpeechSpendError} from '../apps/server/src/modules/fission-speech-spend-dispatch.ts';
import {speechConfig,transcribeSpeech,extractBurnedSubtitles,readTranscriptionResult} from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import {verifyNativeSpeech} from '../apps/server/src/infrastructure/native-transcript-verification.ts';

test('actual ASR and OCR cash dispatch requires immutable platform and current journal evidence',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),organization=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),admin=randomUUID(),reader=randomUUID();
  const workspaceId=workspace,hash='a'.repeat(64),origin='https://cash-speech.fixture.invalid';
  let posts=0,gets=0,mode='success',secondaryRevision='d'.repeat(64),observe:(()=>Promise<void>)|undefined;
  t.mock.method(globalThis,'fetch',async(url:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    const target=new URL(String(url));assert.equal(target.origin,origin,'only the intercepted fixture origin is allowed');
    if(!init?.method||init.method==='GET'){
      if(target.pathname.endsWith('/models'))return Response.json({data:[{id:'faster-whisper-small',capability:'transcription',owned_by:'local',fallback_for:'fixture-primary',revision:secondaryRevision}]});
      gets++;return Response.json({status:'succeeded',result:{text:'原音证据',segments:[{start:0,end:2,text:'原音证据'}]}});
    }
    assert.equal(init?.method,'POST');posts++;await observe?.();
    if(mode==='disconnect')throw new TypeError('fixture connection lost');
    if(mode==='stream')return new Response(new ReadableStream({pull(c){c.error(new Error('fixture truncated body'));}}));
    if(mode!=='success')return Response.json({error:'fixture unavailable'},{status:Number(mode)});
    const result=target.pathname.endsWith('/video/subtitles')
      ?{model:'rapidocr-zh',duration:2,segments:[{start:0,end:2,text:'原音证据',confidence:.99}],coverage:{version:1,complete:true,processedSeconds:2,sampleInterval:.5,sampleCount:4,region:'lower-40-93-percent'}}
      :{language:'zh',language_probability:.99,text:'原音证据',segments:[{start:0,end:2,text:'原音证据',avg_logprob:-.1,no_speech_prob:.01,compression_ratio:1,words:[{word:'原音证据',start:0,end:2,probability:.99}]}]};
    return Response.json(result,{headers:{'x-request-id':'supplier-fixture-'+posts}});
  });
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Speech cash fixture')",[organization]);
    for(const id of [workspace,sibling])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,organization]);
    for(const id of [admin,reader])await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin'),($3,$2,'brand_operator'),($1,$4,'tenant_admin')",[admin,workspace,reader,sibling]);
    await query("INSERT INTO enterprise_speech_policies(organization_id,asr_seconds,ocr_seconds,tts_characters) VALUES($1,1000,1000,1000)",[organization]);
    await query("INSERT INTO platform_ai_capabilities(capability,base_url,api_key,model,enabled) VALUES('transcription',$1,'fixture-secret','fixture-primary',true) ON CONFLICT(capability) DO UPDATE SET base_url=excluded.base_url,api_key=excluded.api_key,model=excluded.model,enabled=true,source_config_id=null,updated_at=now()",[origin]);
    const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'100',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:hash,enabled:true});
    const fixture=async(kind:'audio'|'ocr'='audio',limit='0.5')=>{
      const taskId=randomUUID(),token=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token,created_by) VALUES($1,$2,'frame-analysis','running',$3,'{}',$4,$5)",[taskId,workspace,randomUUID(),token,admin]);
      await authorizeFissionTaskBudget({workspaceId:workspace,taskId,actorId:admin,accountId:account.id,limit,evidenceSha256:hash});
      const run=await withGenerationExecution(token,()=>beginReferenceRun(taskId,workspace,hash,2));
      const chunk=await withGenerationExecution(token,()=>claimReferenceChunk(run,{key:randomUUID(),start:0,end:2,inputStart:0,inputEnd:2},kind,true));
      const key=referenceSpeechRequestKey({workspaceId,runId:run.id,chunkId:chunk.id,kind,attempts:chunk.attempts});
      const config=await speechConfig(workspace),stage=kind==='ocr'?'reference-ocr' as const:'reference-asr' as const;
      return {taskId,token,run,chunk,key,config,stage};
    };
    type Fixture=Awaited<ReturnType<typeof fixture>>;
    const grant=async(f:Fixture,extra:Partial<Parameters<typeof authorizeFissionSpeechSpend>[0]>={})=>authorizeFissionSpeechSpend({workspaceId,taskId:f.taskId,actorId:admin,stage:f.stage,
      requestModel:f.stage==='reference-ocr'?'gateway-subtitle-ocr':f.config.transcriptionModel,...await readFissionSpeechSourceBinding(f.stage),maxRequestUnits:2,maxRequestAmount:'0.2',costBasisSha256:'b'.repeat(64),supplierAccountSha256:'c'.repeat(64),validUntil:new Date(Date.now()+3600000).toISOString(),...extra});
    const call=(f:Fixture,extra:{key?:string;units?:number;beforeSubmit?:()=>Promise<void>}={})=>withGenerationExecution(f.token,()=>f.stage==='reference-ocr'
      ?extractBurnedSubtitles(f.config,Buffer.from('fixture video'),.5,extra.units??2,{strict:true,requireCoverage:true,requestKey:extra.key??f.key,beforeSubmit:extra.beforeSubmit})
      :transcribeSpeech(f.config,Buffer.from('fixture audio'),extra.units??2,10000,{queueTimeoutMs:1000,maxAttempts:3,requestKey:extra.key??f.key,beforeSubmit:extra.beforeSubmit}));
    const rows=async(f:Fixture)=>(await query('SELECT * FROM fission_spend_commitments WHERE task_id=$1 ORDER BY created_at',[f.taskId]))!.rows;
    const denied=async(f:Fixture,code:string,extra:Parameters<typeof call>[1]={})=>{const before=posts;await assert.rejects(call(f,extra),{code});assert.equal(posts,before);};

    await t.test('default empty migration and immutable admin declarations never enroll other tasks',async()=>{
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_speech_spend_authorizations'))!.rows[0].n,0);
      const f=await fixture();await assert.rejects(grant(f,{actorId:reader}),{code:'FISSION_SPEND_ADMIN_REQUIRED'});
      await assert.rejects(grant(f,{workspaceId:sibling}),{code:'FISSION_SPEND_BUDGET_REQUIRED'});
      await assert.rejects(grant(f,{sourceBindingSha256:'d'.repeat(64)}),{code:'FISSION_SPEND_SPEECH_SOURCE_CHANGED'});
      await assert.rejects(grant(f,{secondaryRevision:hash}),{code:'FISSION_SPEND_SPEECH_AUTHORIZATION_INVALID'});
      const validUntil=new Date(Date.now()+3600000).toISOString(),g=await grant(f,{validUntil});
      assert.deepEqual(await grant(f,{validUntil}),{id:g.id,reused:true});
      await assert.rejects(grant(f,{validUntil,maxRequestAmount:'0.3'}),{code:'FISSION_SPEND_SPEECH_AUTHORIZATION_CHANGED'});
      await assert.rejects(query('UPDATE fission_speech_spend_authorizations SET max_request_amount=0 WHERE id=$1',[g.id]),/append only/);
      await assert.rejects(query('DELETE FROM fission_speech_spend_authorizations WHERE id=$1',[g.id]),/append only/);
      await assert.rejects(query("INSERT INTO fission_speech_spend_authorizations(budget_id,workspace_id,stage,request_model,source_binding_sha256,max_request_units,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by) SELECT budget_id,$2,'reference-ocr','gateway-subtitle-ocr',source_binding_sha256,max_request_units,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by FROM fission_speech_spend_authorizations WHERE id=$1",[g.id,sibling]),/FISSION_SPEECH_SPEND_SCOPE_INVALID/);
      const other=await fixture();await denied(other,'FISSION_SPEND_SPEECH_AUTHORIZATION_REQUIRED');assert.deepEqual(await rows(other),[]);
    });
    for(const kind of ['audio','ocr'] as const)await t.test(kind+' reserves exact declared exposure before POST without assuming settlement',async()=>{
      const f=await fixture(kind);await grant(f);const before=posts;
      observe=async()=>{const held=await rows(f);assert.equal(held.length,1);assert.equal(held[0].status,'dispatching');assert.equal(Number(held[0].reserved_amount),.2);};
      await call(f);observe=undefined;assert.equal(posts-before,1);
      const held=await rows(f);assert.equal(held[0].stage,f.stage);assert.equal(held[0].status,'dispatching');assert.match(held[0].provider_request_id,/^supplier-fixture-/);
      await assert.rejects(call(f),error=>error instanceof FissionSpeechSpendError&&error.executionUnknown);assert.equal(posts-before,1,'same journal cannot submit twice');
    });
    await t.test('forged, wrong duration, foreign scope and depleted budget refuse before networking',async()=>{
      const f=await fixture();await grant(f);
      await denied(f,'FISSION_SPEND_SPEECH_JOURNAL_REQUIRED',{key:'e'.repeat(64)});
      await denied(f,'FISSION_SPEND_SPEECH_UNITS_CHANGED',{units:3});
      await grant(await fixture());
      const foreign={...f,config:{...f.config,workspaceId:sibling}};await denied(foreign,'FISSION_SPEND_SPEECH_JOURNAL_REQUIRED');
      const short=await fixture();await grant(short,{maxRequestUnits:1});await denied(short,'FISSION_SPEND_SPEECH_UNITS_UNAUTHORIZED');
      const poor=await fixture('audio','0.1');await grant(poor);await assert.rejects(call(poor));assert.deepEqual(await rows(poor),[]);
    });
    await t.test('platform credential rotation between preparation and dispatch prevents POST',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      await assert.rejects(call(f,{beforeSubmit:async()=>{await query("UPDATE platform_ai_capabilities SET api_key='rotated-fixture' WHERE capability='transcription'");}}),{code:'FISSION_SPEND_SPEECH_SOURCE_CHANGED'});
      assert.equal(posts,before);assert.deepEqual(await rows(f),[]);
      await query("UPDATE platform_ai_capabilities SET api_key='fixture-secret' WHERE capability='transcription'");
    });
    await t.test('secondary requires its own frozen journal selection, declaration and fresh discovery',async()=>{
      const make=async()=>{
        const f=await fixture();f.config.transcriptionModel='faster-whisper-small';
        await query('UPDATE reference_analysis_runs SET secondary_asr=$2::jsonb WHERE id=$1',[f.run.id,JSON.stringify({version:1,binding:hash,selection:{model:'faster-whisper-small',revision:secondaryRevision}})]);
        const chunk=await withGenerationExecution(f.token,()=>claimReferenceChunk(f.run,{key:randomUUID(),start:0,end:2,inputStart:0,inputEnd:2},'secondary-repair',true));
        f.key=referenceSpeechRequestKey({workspaceId,runId:f.run.id,chunkId:chunk.id,kind:'secondary-repair',attempts:chunk.attempts});
        await grant(f,{secondaryRevision});return f;
      };
      const f=await make(),before=posts;await call(f);assert.equal(posts-before,1);
      const changed=await make();secondaryRevision='e'.repeat(64);
      try{await denied(changed,'FISSION_SPEND_SPEECH_SOURCE_CHANGED');assert.deepEqual(await rows(changed),[]);}finally{secondaryRevision='d'.repeat(64);}
    });
    await t.test('expired journal and replaced owner after preparation cannot dispatch',async()=>{
      const stale=await fixture();await grant(stale);
      await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[stale.taskId,randomUUID()]);
      await denied(stale,'GENERATION_EXECUTION_REPLACED');
      const expired=await fixture();await grant(expired);
      await denied(expired,'FISSION_SPEND_SPEECH_JOURNAL_REQUIRED',{beforeSubmit:async()=>{await query("UPDATE reference_analysis_runs SET lease_until=now()-interval '1 second' WHERE id=$1",[expired.run.id]);}});
      const replaced=await fixture();await grant(replaced);
      await denied(replaced,'GENERATION_EXECUTION_REPLACED',{beforeSubmit:async()=>{await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[replaced.taskId,randomUUID()]);}});
    });
    await t.test('real native speech journal reserves once and its cached result never spends again',async()=>{
      const f=await fixture();await grant(f);const asset=randomUUID();
      await query("UPDATE generation_tasks SET parameters='{\"nativeSpeechRecoveryVersion\":1,\"audioMode\":\"model-native\",\"renderMode\":\"ai-original\"}'::jsonb WHERE id=$1",[f.taskId]);
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture',$3,'video','video/mp4',128,'ready')",[asset,workspace,asset]);
      await query("INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,asset_id) VALUES($1,$2,1,1,'fixture',$3)",[workspace,f.taskId,asset]);
      const run=()=>withGenerationExecution(f.token,()=>verifyNativeSpeech(f.config,Buffer.from('fixture audio'),2,{workspaceId,taskId:f.taskId,assetId:asset,expected:'原音证据',recoveryVersion:1}));
      const before=posts;assert.equal((await run()).text,'原音证据');assert.equal((await run()).text,'原音证据');assert.equal(posts-before,1);assert.equal((await rows(f)).length,1);
    });
    for(const kind of ['audio','ocr'] as const)for(const readFails of [false,true])await t.test(kind+' lost COMMIT acknowledgement is never declared not dispatched; readback failure='+readFails,async()=>{
      const f=await fixture(kind);await grant(f);const before=posts;
      const original=Client.prototype.query,armed=new WeakSet<object>();let lost=0,readErrors=0;
      const mock=t.mock.method(Client.prototype,'query',function(this:Client,...args:unknown[]){
        const sql=args[0];
        if(readFails&&lost&&typeof sql==='string'&&sql.startsWith('SELECT r.status FROM fission_spend_commitments r JOIN fission_spend_budgets')){
          readErrors++;const error=new Error('fixture speech readback unavailable'),callback=args.at(-1);
          if(typeof callback==='function'){queueMicrotask(()=>callback(error));return;}
          return Promise.reject(error);
        }
        const result=Reflect.apply(original,this,args);
        if(typeof sql==='string'&&sql.startsWith("UPDATE fission_spend_commitments SET status='dispatching'"))armed.add(this);
        if(sql==='COMMIT'&&armed.delete(this))return Promise.resolve(result).then(()=>{lost++;throw new Error('fixture lost speech COMMIT acknowledgement');});
        return result;
      });
      try{await assert.rejects(call(f),error=>error instanceof FissionSpeechSpendError&&error.executionUnknown);}finally{mock.mock.restore();}
      assert.equal(lost,1);assert.equal(readErrors,readFails?1:0);assert.equal(posts,before);
      const held=await rows(f);assert.equal(held.length,1);assert.equal(held[0].status,readFails?'dispatching':'unknown-execution');assert.equal(held[0].settled_amount,null);
      await assert.rejects(call(f),error=>error instanceof FissionSpeechSpendError&&error.executionUnknown);assert.equal(posts,before);
    });
    await t.test('dispatch transaction failure keeps only a held reservation and sends no request',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      await query("CREATE FUNCTION deny_fixture_speech_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='dispatching' THEN RAISE EXCEPTION 'FIXTURE_DISPATCH_STOPPED'; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER deny_fixture_speech_dispatch BEFORE UPDATE ON fission_spend_commitments FOR EACH ROW EXECUTE FUNCTION deny_fixture_speech_dispatch()');
      try{await assert.rejects(call(f),error=>error instanceof FissionSpeechSpendError&&!error.executionUnknown);}finally{await query('DROP TRIGGER deny_fixture_speech_dispatch ON fission_spend_commitments');await query('DROP FUNCTION deny_fixture_speech_dispatch()');}
      assert.equal(posts,before);assert.equal((await rows(f))[0].status,'held');
    });
    await t.test('owner replacement inside dispatch transaction rolls marking back before POST',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      await query("CREATE FUNCTION replace_fixture_speech_owner() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='dispatching' THEN UPDATE generation_tasks SET execution_token=gen_random_uuid() WHERE id=NEW.task_id; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER replace_fixture_speech_owner AFTER UPDATE ON fission_spend_commitments FOR EACH ROW EXECUTE FUNCTION replace_fixture_speech_owner()');
      try{await denied(f,'GENERATION_EXECUTION_REPLACED');}finally{await query('DROP TRIGGER replace_fixture_speech_owner ON fission_spend_commitments');await query('DROP FUNCTION replace_fixture_speech_owner()');}
      assert.equal(posts,before);assert.equal((await rows(f))[0].status,'held');
      assert.equal((await query('SELECT execution_token FROM generation_tasks WHERE id=$1',[f.taskId]))!.rows[0].execution_token,f.token);
    });
    for(const failure of ['400','429','503','disconnect','stream'])await t.test(failure+' holds unknown exposure and never automatically repeats POST',async()=>{
      const f=await fixture();await grant(f);const before=posts;mode=failure;
      await assert.rejects(call(f));assert.equal(posts-before,1);assert.equal((await rows(f))[0].status,'unknown-execution');
      mode='success';await assert.rejects(call(f));assert.equal(posts-before,1);
      const oldGets=gets;
      const result=await withGenerationExecution(f.token,()=>readTranscriptionResult(f.config,f.key,2,{workspaceId,taskId:f.taskId}));
      assert.equal(result.status,'succeeded');assert.equal(gets-oldGets,1);assert.equal((await rows(f))[0].status,'unknown-execution','result success is not a monetary refund or invoice');
    });
    await t.test('disabled account refuses fresh POST but keeps original result GET available',async()=>{
      const f=await fixture();await grant(f);await query('UPDATE fission_spend_accounts SET accept_reservations=false WHERE id=$1',[account.id]);
      const before=posts;await assert.rejects(call(f));assert.equal(posts,before);
      assert.equal((await withGenerationExecution(f.token,()=>readTranscriptionResult(f.config,f.key,2,{workspaceId,taskId:f.taskId}))).status,'succeeded');
    });
    assert.equal((await query('SELECT 1 FROM billing_ledger'))!.rowCount,0);
  }finally{await dispose();}
});
