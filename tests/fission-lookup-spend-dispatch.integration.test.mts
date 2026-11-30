import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {test} from 'node:test';
import {Client} from 'pg';
import {billingTestDatabase} from './billing-test-database.mts';
import {query} from '../apps/server/src/infrastructure/postgres.ts';
import {withGenerationExecution} from '../apps/server/src/infrastructure/generation-execution.ts';
import {beginReferenceRun} from '../apps/server/src/modules/reference-analysis-runtime.ts';
import {openReferenceReviewJournal} from '../apps/server/src/modules/reference-review-journal.ts';
import {lookupTranscriptReferences} from '../apps/server/src/skills/transcript-proofread/references.ts';
import {resolveDoubaoSearchRuntimeConfig} from '../apps/server/src/modules/settings/api-credentials.ts';
import {authorizeFissionSpendAccount,authorizeFissionTaskBudget,startFissionSpendDispatch} from '../apps/server/src/modules/fission-spend-commitments.ts';
import {authorizeFissionLookupSpend,readFissionLookupSourceBinding} from '../apps/server/src/modules/fission-lookup-spend-dispatch.ts';

test('actual reference lookup reserves separate cash against an owned review receipt and exact source',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),admin=randomUUID(),reader=randomUUID(),hash='a'.repeat(64);
  const env={DOUBAO_SEARCH_ENABLED:'true',DOUBAO_SEARCH_BASE_URL:'https://lookup-cash.fixture.invalid',DOUBAO_SEARCH_API_KEY:'fixture-key',DOUBAO_SEARCH_MODEL:'fixture-search',DOUBAO_SEARCH_ENDPOINT:'/responses'};
  const saved=new Map(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
  let posts=0,mode='success',lastBody='',observe:(()=>Promise<void>)|undefined;
  t.mock.method(globalThis,'fetch',async(url:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    assert.equal(String(url),env.DOUBAO_SEARCH_BASE_URL+'/responses');assert.equal(init?.method,'POST');assert.equal(init.redirect,'error');posts++;await observe?.();
    lastBody=String(init.body);const body=JSON.parse(lastBody);assert.equal(body.model,'fixture-search');assert.deepEqual(body.tools,[{type:'web_search',max_keyword:2}]);
    if(mode==='disconnect')throw new TypeError('fixture lost response');
    if(mode==='stream')return new Response(new ReadableStream({pull(c){c.error(new Error('fixture incomplete response'));}}));
    if(mode!=='success')return Response.json({error:'fixture rejection'},{status:Number(mode)});
    return Response.json({output:[{type:'web_search_tool_result',content:[{url:'https://brand.fixture.invalid/product',title:'品牌资料'}]},
      {type:'message',content:[{type:'output_text',text:JSON.stringify({references:[{url:'https://brand.fixture.invalid/product',summary:'商品名称证据'}]})}]}]},
      {headers:{'x-request-id':'lookup-fixture-'+posts}});
  });
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Lookup cash fixture')",[org]);
    for(const id of [workspace,sibling])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    for(const id of [admin,reader])await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin'),($3,$2,'brand_operator'),($1,$4,'tenant_admin')",[admin,workspace,reader,sibling]);
    const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'100',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:hash,enabled:true});
    const fixture=async(limit:string|null='0.5')=>{
      const taskId=randomUUID(),token=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,execution_token,created_by) VALUES($1,$2,'frame-analysis','running',$3,'{\"analysisPipelineVersion\":3,\"referenceProofreadJournalVersion\":1}',$4,$5)",[taskId,workspace,randomUUID(),token,admin]);
      if(limit!==null)await authorizeFissionTaskBudget({workspaceId:workspace,taskId,actorId:admin,accountId:account.id,limit,evidenceSha256:hash});
      await withGenerationExecution(token,()=>beginReferenceRun(taskId,workspace,hash,2));
      const config=await resolveDoubaoSearchRuntimeConfig(workspace),input={workspaceId:workspace,taskId,transcript:{segments:[{start:0,end:2,text:'品牌商品原音'}]}};
      return {taskId,token,config,input};
    };
    type Fixture=Awaited<ReturnType<typeof fixture>>;
    const grant=async(f:Fixture,extra:Partial<Parameters<typeof authorizeFissionLookupSpend>[0]>={})=>authorizeFissionLookupSpend({workspaceId:workspace,taskId:f.taskId,actorId:admin,...await readFissionLookupSourceBinding(workspace),maxInputBytes:131072,maxKeywords:2,maxRequestAmount:'0.2',costBasisSha256:'b'.repeat(64),supplierAccountSha256:'c'.repeat(64),validUntil:new Date(Date.now()+3600000).toISOString(),...extra});
    const run=(f:Fixture)=>withGenerationExecution(f.token,async()=>{
      const journal=await openReferenceReviewJournal({workspaceId:workspace,taskId:f.taskId,binding:hash});
      return journal.execute('initial','lookup',hash,()=>lookupTranscriptReferences(f.input,f.config,fetch,{strictExecution:true,now:journal.now}));
    });
    const rows=async(f:Fixture)=>(await query('SELECT * FROM fission_spend_commitments WHERE task_id=$1',[f.taskId]))!.rows;
    const receipt=async(f:Fixture)=>(await query("SELECT * FROM reference_review_requests WHERE task_id=$1 AND stage='lookup'",[f.taskId]))!.rows[0];
    const pauseAfterReserve=async(f:Fixture)=>{
      await query("CREATE FUNCTION pause_fixture_lookup_account() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.stage='reference-lookup' THEN UPDATE fission_spend_accounts SET accept_reservations=false WHERE id=NEW.account_id; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER pause_fixture_lookup_account AFTER INSERT ON fission_spend_commitments FOR EACH ROW EXECUTE FUNCTION pause_fixture_lookup_account()');
      try{await assert.rejects(run(f),{code:'REFERENCE_LOOKUP_NOT_DISPATCHED'});}finally{
        await query('DROP TRIGGER pause_fixture_lookup_account ON fission_spend_commitments');await query('DROP FUNCTION pause_fixture_lookup_account()');
        await query('UPDATE fission_spend_accounts SET accept_reservations=true WHERE id=$1',[account.id]);
      }
    };
    await t.test('migration is default empty; declarations are scoped admin only, immutable and idempotent',async()=>{
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_lookup_spend_authorizations'))!.rows[0].n,0);
      const f=await fixture();await assert.rejects(grant(f,{actorId:reader}),{code:'FISSION_SPEND_ADMIN_REQUIRED'});
      await assert.rejects(grant(f,{workspaceId:sibling}),{code:'FISSION_SPEND_BUDGET_REQUIRED'});
      await assert.rejects(grant(f,{sourceBindingSha256:'e'.repeat(64)}),{code:'FISSION_SPEND_LOOKUP_SOURCE_CHANGED'});
      const validUntil=new Date(Date.now()+3600000).toISOString(),g=await grant(f,{validUntil});
      assert.deepEqual(await grant(f,{validUntil}),{id:g.id,reused:true});
      await assert.rejects(grant(f,{validUntil,maxRequestAmount:'0.3'}),{code:'FISSION_SPEND_LOOKUP_AUTHORIZATION_CHANGED'});
      await assert.rejects(query('UPDATE fission_lookup_spend_authorizations SET max_request_amount=0 WHERE id=$1',[g.id]),/append only/);
      await assert.rejects(query('DELETE FROM fission_lookup_spend_authorizations WHERE id=$1',[g.id]),/append only/);
      await assert.rejects(query("INSERT INTO fission_lookup_spend_authorizations(budget_id,workspace_id,source_binding_sha256,max_input_bytes,max_keywords,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by) SELECT budget_id,$2,source_binding_sha256,max_input_bytes,max_keywords,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by FROM fission_lookup_spend_authorizations WHERE id=$1",[g.id,sibling]),/FISSION_SPEECH_SPEND_SCOPE_INVALID/);
      const other=await fixture();const before=posts;await assert.rejects(run(other),{code:'FISSION_SPEND_STAGE_NOT_ADAPTED'});assert.equal(posts,before);
      assert.equal((await query('SELECT 1 FROM reference_review_requests WHERE task_id=$1',[other.taskId]))!.rowCount,0);
    });
    await t.test('actual journal reserves before POST and reuses sources without automatic money settlement',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      observe=async()=>{const held=await rows(f);assert.equal(held.length,1);assert.equal(held[0].status,'dispatching');assert.equal(Number(held[0].reserved_amount),.2);};
      try{assert.equal((await run(f)).result.status,'verified');}finally{observe=undefined;}
      assert.equal((await run(f)).reused,true);assert.equal(posts-before,1);
      const held=(await rows(f))[0];assert.equal(held.stage,'reference-lookup');assert.equal(held.status,'dispatching');assert.match(held.provider_request_id,/^lookup-fixture-/);
      const saved=await receipt(f);
      await assert.rejects(query("UPDATE reference_review_requests SET lookup_dispatch_state='not-dispatched' WHERE id=$1",[saved.id]),/REFERENCE_LOOKUP_DISPATCH_IRREVERSIBLE/);
      await assert.rejects(query('UPDATE reference_review_requests SET lookup_payload_sha256=$2 WHERE id=$1',[saved.id,'f'.repeat(64)]),/REFERENCE_LOOKUP_PAYLOAD_IMMUTABLE/);
      await assert.rejects(query('UPDATE reference_review_requests SET lookup_recovery_count=1 WHERE id=$1',[saved.id]),/REFERENCE_LOOKUP_RECOVERY_COUNTER_INVALID/);
    });
    await t.test('serialized task inputs cannot replace a live request context',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      await assert.rejects(()=>withGenerationExecution(f.token,()=>lookupTranscriptReferences(f.input,f.config,fetch,{strictExecution:true})),{code:'FISSION_SPEND_LOOKUP_JOURNAL_REQUIRED'});
      assert.equal(posts,before);assert.deepEqual(await rows(f),[]);
    });
    await t.test('changed source, input ceiling and insufficient allowance all stop before networking',async()=>{
      const f=await fixture();await grant(f);const before=posts;process.env.DOUBAO_SEARCH_API_KEY='changed-fixture';
      try{await assert.rejects(run(f));assert.deepEqual(await rows(f),[]);}finally{process.env.DOUBAO_SEARCH_API_KEY=env.DOUBAO_SEARCH_API_KEY;}
      const short=await fixture();await grant(short,{maxInputBytes:1});await assert.rejects(run(short));assert.deepEqual(await rows(short),[]);
      const poor=await fixture('0.1');await grant(poor);await assert.rejects(run(poor));assert.deepEqual(await rows(poor),[]);assert.equal(posts,before);
    });
    for(const failure of ['400','429','503','disconnect','stream'])await t.test(failure+' conservatively holds unknown cash and blocks another lookup',async()=>{
      const f=await fixture();await grant(f);const before=posts;mode=failure;
      try{await assert.rejects(run(f),{code:'REFERENCE_LOOKUP_EXECUTION_UNKNOWN'});}finally{mode='success';}
      assert.equal(posts-before,1);assert.equal((await rows(f))[0].status,'unknown-execution');
      await assert.rejects(run(f),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});assert.equal(posts-before,1);
    });
    await t.test('unlinked legacy lookup remains available and does not invent a cash authorization',async()=>{
      const f=await fixture(null),before=posts;assert.equal((await run(f)).result.status,'verified');assert.equal(posts-before,1);assert.deepEqual(await rows(f),[]);
    });
    await t.test('owner replacement during response headers never saves result or frees the pending charge',async()=>{
      const f=await fixture();await grant(f);const before=posts,replacement=randomUUID();
      observe=async()=>{await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[f.taskId,replacement]);};
      try{await assert.rejects(run(f),{code:'GENERATION_EXECUTION_REPLACED'});}finally{observe=undefined;}
      assert.equal(posts-before,1);assert.equal((await rows(f))[0].status,'unknown-execution');
      f.token=replacement;await withGenerationExecution(f.token,()=>beginReferenceRun(f.taskId,workspace,hash,2));
      await assert.rejects(run(f),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});assert.equal(posts-before,1);
    });
    await t.test('dispatch marking failure rolls back and leaves only a held reservation',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      await query("CREATE FUNCTION deny_fixture_lookup_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='dispatching' THEN RAISE EXCEPTION 'FIXTURE_DISPATCH_STOPPED'; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER deny_fixture_lookup_dispatch BEFORE UPDATE ON fission_spend_commitments FOR EACH ROW EXECUTE FUNCTION deny_fixture_lookup_dispatch()');
      try{await assert.rejects(run(f));}finally{await query('DROP TRIGGER deny_fixture_lookup_dispatch ON fission_spend_commitments');await query('DROP FUNCTION deny_fixture_lookup_dispatch()');}
      assert.equal(posts,before);assert.equal((await rows(f))[0].status,'held');
      assert.equal((await receipt(f)).lookup_recovery_count,2);assert.equal((await receipt(f)).lookup_dispatch_state,'not-dispatched');
      await assert.rejects(run(f),{code:'REFERENCE_LOOKUP_RECOVERY_EXHAUSTED'});assert.equal(posts,before);assert.equal((await rows(f)).length,1);
    });
    await t.test('one transient pre-POST transaction failure recovers automatically using the same receipt, payload and reservation',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      await query('CREATE SEQUENCE fixture_lookup_dispatch_sequence');
      await query("CREATE FUNCTION fail_fixture_lookup_once() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='dispatching' AND nextval('fixture_lookup_dispatch_sequence')=1 THEN RAISE EXCEPTION 'FIXTURE_TRANSIENT_DISPATCH'; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER fail_fixture_lookup_once BEFORE UPDATE ON fission_spend_commitments FOR EACH ROW EXECUTE FUNCTION fail_fixture_lookup_once()');
      try{assert.equal((await run(f)).result.status,'verified');}finally{await query('DROP TRIGGER fail_fixture_lookup_once ON fission_spend_commitments');await query('DROP FUNCTION fail_fixture_lookup_once()');await query('DROP SEQUENCE fixture_lookup_dispatch_sequence');}
      const held=await rows(f),saved=await receipt(f);assert.equal(posts-before,1);assert.equal(held.length,1);assert.equal(held[0].request_key,saved.id);assert.equal(saved.lookup_recovery_count,1);
      assert.equal(saved.lookup_dispatch_state,'dispatching');assert.equal(saved.lookup_payload_sha256,createHash('sha256').update(JSON.stringify(lastBody)).digest('hex'));
      assert.equal((await query("SELECT count(*)::int AS n FROM fission_spend_events WHERE commitment_id=$1 AND event_type='reserved'",[held[0].id]))!.rows[0].n,1);
      assert.equal((await run(f)).reused,true);assert.equal(posts-before,1);
    });
    await t.test('a successor reclaims a provably undispatched running receipt after a worker crash',async()=>{
      const f=await fixture();await grant(f);const before=posts,id=randomUUID();
      await withGenerationExecution(f.token,()=>openReferenceReviewJournal({workspaceId:workspace,taskId:f.taskId,binding:hash}));
      await query("INSERT INTO reference_review_requests(id,workspace_id,task_id,phase,stage,input_binding,status,owner_token,lookup_dispatch_state) VALUES($1,$2,$3,'initial','lookup',$4,'running',$5,'not-dispatched')",[id,workspace,f.taskId,hash,f.token]);
      f.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[f.taskId,f.token]);
      await withGenerationExecution(f.token,()=>beginReferenceRun(f.taskId,workspace,hash,2));
      assert.equal((await run(f)).result.status,'verified');assert.equal(posts-before,1);assert.equal((await receipt(f)).id,id);assert.equal((await receipt(f)).lookup_recovery_count,1);
    });
    await t.test('a successor adopts only the original held money after a known local account pause',async()=>{
      const f=await fixture();await grant(f);const before=posts;await pauseAfterReserve(f);
      const held=(await rows(f))[0],saved=await receipt(f);assert.equal(held.status,'held');assert.equal(saved.lookup_recovery_count,0);assert.equal(posts,before);
      f.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[f.taskId,f.token]);
      await withGenerationExecution(f.token,()=>beginReferenceRun(f.taskId,workspace,hash,2));
      assert.equal((await run(f)).result.status,'verified');assert.equal(posts-before,1);assert.equal((await rows(f)).length,1);assert.equal((await rows(f))[0].id,held.id);assert.equal((await receipt(f)).id,saved.id);
      assert.equal((await rows(f))[0].owner_token,f.token);
    });
    await t.test('changing the body of a known undispatched retry never creates a different paid request',async()=>{
      const f=await fixture();await grant(f);const before=posts;await pauseAfterReserve(f);const saved=await receipt(f);
      f.input.transcript.segments[0].text='不得更换原始待核查内容';
      await assert.rejects(run(f),{code:'REFERENCE_LOOKUP_NOT_DISPATCHED'});assert.equal(posts,before);assert.equal((await rows(f)).length,1);
      assert.equal((await receipt(f)).id,saved.id);assert.equal((await receipt(f)).lookup_payload_sha256,saved.lookup_payload_sha256);
    });
    await t.test('an inconsistent not-dispatched marker cannot replay a request whose money crossed dispatch',async()=>{
      const f=await fixture();await grant(f);const before=posts;await pauseAfterReserve(f);const held=(await rows(f))[0];
      await withGenerationExecution(f.token,()=>startFissionSpendDispatch({workspaceId:workspace,taskId:f.taskId,id:held.id}));
      await assert.rejects(run(f),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});assert.equal(posts,before);assert.equal((await rows(f))[0].status,'dispatching');
    });
    await t.test('a plain error code is not evidence that no request was dispatched',async()=>{
      const f=await fixture();await grant(f);const before=posts;
      await assert.rejects(()=>withGenerationExecution(f.token,async()=>{
        const journal=await openReferenceReviewJournal({workspaceId:workspace,taskId:f.taskId,binding:hash});
        return journal.execute('initial','lookup',hash,async()=>{throw Object.assign(new Error('untrusted error classification'),{code:'FISSION_SPEND_LOOKUP_DISPATCH_FAILED'});});
      }),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});
      await assert.rejects(run(f),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});assert.equal(posts,before);assert.equal((await receipt(f)).lookup_recovery_count,0);
    });
    await t.test('a lost COMMIT acknowledgement never retries a persisted dispatch boundary',async()=>{
      const f=await fixture();await grant(f);const before=posts,armed=new WeakSet<object>(),original=Client.prototype.query;let lost=0;
      const mock=t.mock.method(Client.prototype,'query',function(this:Client,...args:unknown[]){
        const result=Reflect.apply(original,this,args),sql=args[0];
        if(typeof sql==='string'&&sql.includes("SET lookup_dispatch_state='dispatching'"))armed.add(this);
        if(sql==='COMMIT'&&armed.delete(this))return Promise.resolve(result).then(()=>{lost++;throw new Error('fixture lost COMMIT acknowledgement');});
        return result;
      });
      try{await assert.rejects(run(f),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});}finally{mock.mock.restore();}
      assert.equal(lost,1);assert.equal(posts,before);assert.equal((await rows(f))[0].status,'unknown-execution');
      assert.equal((await receipt(f)).lookup_dispatch_state,'dispatching');assert.equal((await receipt(f)).lookup_recovery_count,0);
      await assert.rejects(run(f),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});assert.equal(posts,before);assert.equal((await rows(f)).length,1);
    });
    await t.test('account closure prevents new lookups but leaves the existing reference receipt reusable',async()=>{
      const old=await fixture();await grant(old);await run(old);const fresh=await fixture();await grant(fresh);const before=posts;
      await query('UPDATE fission_spend_accounts SET accept_reservations=false WHERE id=$1',[account.id]);
      assert.equal((await run(old)).reused,true);await assert.rejects(run(fresh));assert.equal(posts,before);assert.deepEqual(await rows(fresh),[]);
    });
    assert.equal((await query('SELECT 1 FROM billing_ledger'))!.rowCount,0);
  }finally{for(const [key,value]of saved){if(value===undefined)delete process.env[key];else process.env[key]=value;}await dispose();}
});
