import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from 'pg';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { getConfiguredAiProvider } from '../apps/server/src/infrastructure/ai-providers/configured-provider.ts';
import { ENTERPRISE_AI_ORIGIN } from '../apps/server/src/infrastructure/ai-providers/enterprise-config.ts';
import type { AiCapability } from '../apps/server/src/infrastructure/ai-providers/platform-config.ts';
import type { AiGenerateInput } from '../apps/server/src/infrastructure/ai-providers/types.ts';
import { encryptSecret } from '../apps/server/src/modules/settings/secrets.ts';
import { authorizeFissionSpendAccount,authorizeFissionTaskBudget,readFissionSpendBudget } from '../apps/server/src/modules/fission-spend-commitments.ts';
import { authorizeFissionChatSpend,withFissionSpendRequest } from '../apps/server/src/modules/fission-chat-spend-dispatch.ts';
import { creativeRequestProvider } from '../apps/server/src/modules/creative-request-journal.ts';
import { executeReferenceModel } from '../apps/server/src/modules/reference-model-journal.ts';
import { beginReferenceRun } from '../apps/server/src/modules/reference-analysis-runtime.ts';
import { openReferenceReviewJournal } from '../apps/server/src/modules/reference-review-journal.ts';
import { transcribeSpeech,synthesizeSpeech,extractBurnedSubtitles,defaultSpeechSettings } from '../apps/server/src/infrastructure/ai-providers/speech.ts';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';

test('actual configured chat dispatch reserves declared money before POST and never infers cash settlement',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),organization=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),admin=randomUUID(),reader=randomUUID();
  const hash='a'.repeat(64),basis='b'.repeat(64),supplier='c'.repeat(64);
  const sources=new Map<AiCapability,string>();let posts=0,mode='success',historicalReads=0;
  let verifyDispatch:(()=>Promise<void>)|undefined;
  t.mock.method(globalThis,'fetch',async(url:Parameters<typeof fetch>[0],options?:RequestInit)=>{
    if(String(url).startsWith(ENTERPRISE_AI_ORIGIN+'/v1/videos/paid-existing')){
      assert.equal(options?.method,'GET');historicalReads++;
      if(String(url).endsWith('/content')){const bytes=Buffer.alloc(128);bytes.write('ftyp',4);return new Response(bytes);}
      return new Response(JSON.stringify({id:'paid-existing',status:'completed',seconds:5}));
    }
    assert.equal(String(url),ENTERPRISE_AI_ORIGIN+'/v1/chat/completions','only intercepted enterprise gateway is allowed');
    posts++;assert.equal(options?.method,'POST');await verifyDispatch?.();
    if(mode==='disconnect')throw new TypeError('fixture lost connection');
    return new Response(JSON.stringify({id:'cash-fixture-request-'+posts,usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20},
      cost:0,choices:[{message:{content:'{"scene":"Fixture","shots":[]}'}}]}),{status:mode==='503'?503:200,headers:{'content-type':'application/json'}});
  });
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Cash dispatch fixture')",[organization]);
    for(const id of [workspace,sibling])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,organization]);
    for(const id of [admin,reader])await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin'),($3,$2,'brand_operator'),($1,$4,'tenant_admin')",[admin,workspace,reader,sibling]);
    await query('INSERT INTO enterprise_ai_settings(organization_id,enabled) VALUES($1,true)',[organization]);
    for(const capability of ['storyboard','video_analysis','transcript_proofread'] as const){
      const id=randomUUID();sources.set(capability,id);
      await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,$3,'cash-fixture-model',$4::jsonb)",[id,organization,capability,JSON.stringify(encryptSecret('mock-only-key'))]);
      await query('INSERT INTO enterprise_ai_bindings(organization_id,capability,config_id) VALUES($1,$2,$3)',[organization,capability,id]);
    }
    const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'100',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:hash,enabled:true});
    const task=async(limit:string|null='0.5',type='storyboard',accountId=account.id)=>{
      const id=randomUUID(),token=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,parameters,idempotency_key,execution_token,created_by) VALUES($1,$2,$3,'running',$4::jsonb,$5,$6,$7)",[id,workspace,type,JSON.stringify({creativePolicyVersion:1,count:1,analysisPipelineVersion:3,referenceModelJournalVersion:1,referenceProofreadJournalVersion:1}),randomUUID(),token,admin]);
      const value={workspaceId:workspace,taskId:id,token};
      if(limit!==null)await authorizeFissionTaskBudget({...value,actorId:admin,accountId,limit,evidenceSha256:hash});
      return value;
    };
    type Task=Awaited<ReturnType<typeof task>>;
    const grant=(value:Task,stage:Parameters<typeof authorizeFissionChatSpend>[0]['stage']='script',capability:AiCapability='storyboard',extra:Partial<Parameters<typeof authorizeFissionChatSpend>[0]>={})=>authorizeFissionChatSpend({...value,actorId:admin,stage,capability,sourceConfigId:sources.get(capability)!,sourceRevision:1,bindingRevision:1,enterpriseRevision:1,maxRequestAmount:'0.2',costBasisSha256:basis,supplierAccountSha256:supplier,validUntil:new Date(Date.now()+3600000).toISOString(),...extra});
    const input=(value:Task,extra:Record<string,unknown>={}):AiGenerateInput=>({...value,taskType:'storyboard',provider:'openai-compatible',model:'cash-fixture-model',inputReferences:{},parameters:{userPrompt:'Fixture only',creativeRequestJournalVersion:1,...extra}});
    const scripted=async(value:Task)=>{
      const configured=(await getConfiguredAiProvider(workspace,'storyboard'))!;
      const provider=creativeRequestProvider(configured.provider,{...value,binding:hash,variant:()=>1});
      return ()=>withGenerationExecution(value.token,()=>provider.generate(input(value)));
    };
    const commitments=async(value:Task)=>(await query('SELECT * FROM fission_spend_commitments WHERE task_id=$1 ORDER BY created_at',[value.taskId]))!.rows;

    await t.test('migration stays empty and historical unlinked configured calls retain the existing path',async()=>{
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_chat_spend_authorizations'))!.rows[0].n,0);
      const value=await task(null),configured=(await getConfiguredAiProvider(workspace))!,before=posts;
      assert.equal((await configured.provider.generate(input(value))).status,'succeeded');assert.equal(posts-before,1);assert.deepEqual(await commitments(value),[]);
    });
    await t.test('v2 pause stops linked and unlinked POSTs, preserves creative reuse and resumes without consumed slots',async()=>{
      const freeze=async(value:Task)=>query('UPDATE generation_tasks SET input_snapshot=$2::jsonb WHERE id=$1',[value.taskId,JSON.stringify({outputQualityPolicy:{qualityResilienceVersion:2}})]);
      await query('INSERT INTO quality_resilience_dispatch_controls(workspace_id,paused,updated_by) VALUES($1,true,$2)',[workspace,admin]);
      try{
        for(const limit of ['0.5',null]){
          const value=await task(limit);await freeze(value);if(limit)await grant(value);
          const configured=(await getConfiguredAiProvider(workspace))!,before=posts;
          const result=await configured.provider.generate(input(value));
          assert.equal(result.metadata?.errorCode,'QUALITY_RESILIENCE_DISPATCH_PAUSED');
          assert.equal(result.metadata?.dispatchState,'not-dispatched');
          assert.equal(posts,before);assert.deepEqual(await commitments(value),[]);
        }
        const value=await task();await freeze(value);await grant(value);const run=await scripted(value),before=posts;
        await assert.rejects(run,{code:'QUALITY_RESILIENCE_DISPATCH_PAUSED'});
        assert.equal((await query('SELECT 1 FROM generation_creative_requests WHERE task_id=$1',[value.taskId]))!.rowCount,0);
        await query('UPDATE quality_resilience_dispatch_controls SET paused=false WHERE workspace_id=$1',[workspace]);
        assert.equal((await run()).status,'succeeded');assert.equal(posts,before+1);
        await query('UPDATE quality_resilience_dispatch_controls SET paused=true WHERE workspace_id=$1',[workspace]);
        assert.equal((await run()).status,'succeeded');assert.equal(posts,before+1);
        assert.equal((await commitments(value))[0].status,'dispatching','pause never frees an in-flight commitment');
      }finally{await query('DELETE FROM quality_resilience_dispatch_controls WHERE workspace_id=$1',[workspace]);}
    });

    await t.test('stage declarations require actual scoped admins, exact source revisions and valid immutable pairs',async()=>{
      const value=await task();await assert.rejects(grant(value,'script','storyboard',{actorId:reader}),{code:'FISSION_SPEND_ADMIN_REQUIRED'});
      await assert.rejects(grant(value,'script','storyboard',{sourceRevision:2}),{code:'FISSION_SPEND_STAGE_SOURCE_CHANGED'});
      await assert.rejects(grant(value,'script','video_analysis'),{code:'FISSION_SPEND_STAGE_AUTHORIZATION_INVALID'});
      await assert.rejects(grant(value,'script','storyboard',{workspaceId:sibling}),{code:'FISSION_SPEND_BUDGET_REQUIRED'});
      const until=new Date(Date.now()+3600000).toISOString(),authorized=await grant(value,'script','storyboard',{validUntil:until});
      assert.deepEqual(await grant(value,'script','storyboard',{validUntil:until}),{id:authorized.id,reused:true});
      await assert.rejects(grant(value,'script','storyboard',{validUntil:until,maxRequestAmount:'0.3'}),{code:'FISSION_SPEND_STAGE_AUTHORIZATION_CHANGED'});
      await assert.rejects(query('UPDATE fission_chat_spend_authorizations SET max_request_amount=0 WHERE id=$1',[authorized.id]),/append only/);
      await assert.rejects(query('DELETE FROM fission_chat_spend_authorizations WHERE id=$1',[authorized.id]),/append only/);
      const foreignOrg=randomUUID(),foreignSource=randomUUID();
      await query("INSERT INTO organizations(id,name) VALUES($1,'Other enterprise')",[foreignOrg]);
      await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Other source','fixture',$3::jsonb)",[foreignSource,foreignOrg,JSON.stringify(encryptSecret('mock-only-key'))]);
      await assert.rejects(query("INSERT INTO fission_chat_spend_authorizations(budget_id,workspace_id,stage,capability,source_config_id,source_revision,binding_revision,enterprise_revision,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by) SELECT budget_id,workspace_id,'audit',capability,$2,source_revision,binding_revision,enterprise_revision,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by FROM fission_chat_spend_authorizations WHERE id=$1",[authorized.id,foreignSource]),/FISSION_CHAT_SPEND_SOURCE_SCOPE_INVALID/);
    });
    await t.test('serialized journal impostors and missing stage declarations never reach the gateway',async()=>{
      const value=await task(),configured=(await getConfiguredAiProvider(workspace))!,before=posts;
      await assert.rejects(configured.provider.generate({...input(value),workspaceId:sibling}),{code:'AI_REQUEST_WORKSPACE_CHANGED'});
      const result=await configured.provider.generate(input(value,{fissionSpendRequest:{requestKey:randomUUID(),binding:hash,stage:'script'}}));
      assert.equal(result.metadata?.errorCode,'FISSION_SPEND_JOURNAL_REQUIRED');assert.equal(result.metadata?.dispatchState,'not-dispatched');
      const run=await scripted(value),missing=await run();assert.equal(missing.metadata?.errorCode,'FISSION_SPEND_STAGE_AUTHORIZATION_REQUIRED');
      assert.equal(posts,before);assert.deepEqual(await commitments(value),[]);
    });
    await t.test('actual creative journal reserves before fetch, saves response once and retains unsettled money',async()=>{
      const value=await task();await grant(value);const run=await scripted(value),before=posts;
      verifyDispatch=async()=>{const rows=await commitments(value);assert.equal(rows.length,1);assert.equal(rows[0].status,'dispatching');assert.equal(rows[0].reserved_amount,'0.200000000000');};
      try{
        const first=await run();assert.equal(first.status,'succeeded');assert.ok(first.metadata?.fissionSpendCommitmentId);
        assert.equal(first.metadata?.fissionSpendSettlement,'pending-independent-reconciliation');assert.equal((await run()).status,'succeeded');assert.equal(posts-before,1);
        const row=(await commitments(value))[0];assert.equal(row.status,'dispatching');assert.equal(row.settled_amount,null);assert.match(row.provider_request_id,/^cash-fixture-request-/);
        const report=await readFissionSpendBudget({...value,actorId:admin});assert.equal(report.taskOccupied,'0.200000000000');assert.equal(report.completePipelineCost,false);assert.equal(report.supplierCeilingVerified,false);
      }finally{verifyDispatch=undefined;}
    });
    await t.test('insufficient task budget rejects the actual journal request before any POST',async()=>{
      const value=await task('0.1');await grant(value);const run=await scripted(value),before=posts,result=await run();
      assert.equal(result.status,'failed');assert.equal(result.metadata?.errorCode,'FISSION_SPEND_TASK_EXHAUSTED');assert.equal(result.metadata?.dispatchState,'not-dispatched');assert.equal(posts,before);assert.deepEqual(await commitments(value),[]);
      const receipt=(await query('SELECT status,result FROM generation_creative_requests WHERE task_id=$1',[value.taskId]))!.rows[0];assert.equal(receipt.status,'failed');assert.equal(receipt.result.metadata.dispatchState,'not-dispatched');
    });
    await t.test('concurrent actual providers share enterprise cash authority rather than each spending the same remainder',async()=>{
      const euro=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'EUR',limit:'0.2',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:hash,enabled:true});
      const first=await task('0.2','storyboard',euro.id),second=await task('0.2','storyboard',euro.id);await grant(first);await grant(second);
      const runs=[await scripted(first),await scripted(second)],before=posts,results=await Promise.all(runs.map(run=>run()));
      assert.equal(results.filter(result=>result.status==='succeeded').length,1);assert.equal(results.filter(result=>result.metadata?.errorCode==='FISSION_SPEND_ENTERPRISE_EXHAUSTED').length,1);assert.equal(posts-before,1);
      assert.equal((await readFissionSpendBudget({...first,actorId:admin})).enterpriseOccupied,'0.200000000000');
    });
    for(const failure of ['503','disconnect'])await t.test(failure+' remains occupied without adapter retries or replay POSTs',async()=>{
      const value=await task();await grant(value);const run=await scripted(value),before=posts;mode=failure;
      try{assert.equal((await run()).status,'failed');assert.equal(posts-before,1);const row=(await commitments(value))[0];assert.equal(row.status,'unknown-execution');assert.equal(row.settled_amount,null);
        await assert.rejects(run(),{code:'CREATIVE_EXECUTION_UNKNOWN'});assert.equal(posts-before,1);
      }finally{mode='success';}
    });
    await t.test('an already dispatched reservation is unknown, never a not-dispatched result or another POST',async()=>{
      const value=await task();await grant(value);const configured=(await getConfiguredAiProvider(workspace,'storyboard'))!,before=posts;
      const scope={...value,stage:'script' as const,requestKey:randomUUID(),binding:hash};
      const run=()=>withGenerationExecution(value.token,()=>withFissionSpendRequest(scope,()=>configured.provider.generate(input(value))));
      assert.equal((await run()).status,'succeeded');assert.equal(posts-before,1);
      await assert.rejects(run(),{code:'FISSION_SPEND_CHAT_EXECUTION_UNKNOWN'});
      assert.equal(posts-before,1);const rows=await commitments(value);assert.equal(rows.length,1);assert.equal(rows[0].status,'unknown-execution');
      assert.equal((await readFissionSpendBudget({...value,actorId:admin})).taskOccupied,'0.200000000000');
    });
    for(const readFails of [false,true])await t.test('lost chat dispatch COMMIT acknowledgement retains unknown execution; readback failure='+readFails,async()=>{
      const value=await task();await grant(value);const run=await scripted(value),before=posts;
      const original=Client.prototype.query,armed=new WeakSet<object>();let lost=0,readErrors=0;
      const mock=t.mock.method(Client.prototype,'query',function(this:Client,...args:unknown[]){
        const sql=args[0];
        if(readFails&&lost&&typeof sql==='string'&&sql.startsWith('SELECT r.status FROM fission_spend_commitments r JOIN fission_spend_budgets')){
          readErrors++;const error=new Error('fixture readback unavailable'),callback=args.at(-1);
          if(typeof callback==='function'){queueMicrotask(()=>callback(error));return;}
          return Promise.reject(error);
        }
        const result=Reflect.apply(original,this,args);
        if(typeof sql==='string'&&sql.startsWith("UPDATE fission_spend_commitments SET status='dispatching'"))armed.add(this);
        if(sql==='COMMIT'&&armed.delete(this))return Promise.resolve(result).then(()=>{lost++;throw new Error('fixture lost COMMIT acknowledgement');});
        return result;
      });
      try{await assert.rejects(run(),{code:'FISSION_SPEND_CHAT_EXECUTION_UNKNOWN'});}finally{mock.mock.restore();}
      assert.equal(lost,1);assert.equal(readErrors,readFails?1:0);assert.equal(posts,before);
      const rows=await commitments(value);assert.equal(rows.length,1);assert.equal(rows[0].status,readFails?'dispatching':'unknown-execution');
      assert.equal(rows[0].settled_amount,null);
      const receipt=(await query('SELECT status,result FROM generation_creative_requests WHERE task_id=$1',[value.taskId]))!.rows[0];
      assert.equal(receipt.status,'unknown-execution');assert.equal(receipt.result,null);
      await assert.rejects(run(),{code:'CREATIVE_EXECUTION_UNKNOWN'});assert.equal(posts,before);
      assert.equal((await readFissionSpendBudget({...value,actorId:admin})).taskOccupied,'0.200000000000');
    });
    await t.test('a genuinely rolled back chat dispatch preserves held money without falsely advancing the cash boundary',async()=>{
      const value=await task();await grant(value);const run=await scripted(value),before=posts;
      await query("CREATE FUNCTION fixture_chat_dispatch_rollback() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='dispatching' THEN RAISE EXCEPTION 'FIXTURE_CHAT_ROLLBACK'; END IF; RETURN NEW; END $$");
      await query('CREATE TRIGGER fixture_chat_dispatch_rollback BEFORE UPDATE ON fission_spend_commitments FOR EACH ROW EXECUTE FUNCTION fixture_chat_dispatch_rollback()');
      try{await assert.rejects(run(),{code:'P0001'});}
      finally{await query('DROP TRIGGER fixture_chat_dispatch_rollback ON fission_spend_commitments');await query('DROP FUNCTION fixture_chat_dispatch_rollback()');}
      assert.equal(posts,before);const rows=await commitments(value);assert.equal(rows.length,1);assert.equal(rows[0].status,'held');
    });
    await t.test('real reference-model journal uses distinct visual and narrative reservations and cached receipts',async()=>{
      const value=await task('0.5','frame-analysis');await grant(value,'reference-visual','video_analysis');await grant(value,'reference-narrative','video_analysis');
      const configured=(await getConfiguredAiProvider(workspace,'video_analysis'))!,before=posts;
      await withGenerationExecution(value.token,async()=>{
        await beginReferenceRun(value.taskId,workspace,hash,5);
        for(const slot of ['visual-0','narrative-global']){
          const scope={...value,slot,binding:hash};
          const run=()=>executeReferenceModel(scope,()=>configured.provider.generate({...input(value),taskType:'frame-analysis',parameters:{userPrompt:'Fixture',referenceModelRequestJournalVersion:1}}));
          assert.equal((await run()).status,'succeeded');assert.equal((await run()).status,'succeeded');
        }
      });
      assert.equal(posts-before,2);assert.deepEqual((await commitments(value)).map(row=>row.stage).sort(),['reference-narrative','reference-visual']);
    });
    await t.test('all remaining declared chat stages enforce their exact capability through runtime-only context',async()=>{
      const value=await task('2'),before=posts;
      for(const [stage,capability]of [['concept','storyboard'],['audit','storyboard'],['reference-review','transcript_proofread'],['output-review','video_analysis']] as const){
        await grant(value,stage,capability);const configured=(await getConfiguredAiProvider(workspace,capability))!;
        const result=await withGenerationExecution(value.token,()=>withFissionSpendRequest({...value,stage,requestKey:randomUUID(),binding:hash},()=>configured.provider.generate(input(value))));assert.equal(result.status,'succeeded');
      }
      assert.equal(posts-before,4);assert.equal((await commitments(value)).length,4);
    });
    await t.test('unadapted worker speech, OCR, video and new lookup dispatches fail closed without networking',async()=>{
      const value=await task('0.5','frame-analysis'),before=posts;
      const speech={...defaultSpeechSettings,baseUrl:ENTERPRISE_AI_ORIGIN,apiKey:'mock-only-key'};
      await withGenerationExecution(value.token,async()=>{
        for(const operation of [()=>transcribeSpeech(speech,Buffer.from('fixture'),5),()=>synthesizeSpeech(speech,'Fixture'),()=>extractBurnedSubtitles(speech,Buffer.from('fixture'),.5,5)])
          await assert.rejects(operation(),{code:'FISSION_SPEND_STAGE_NOT_ADAPTED'});
        await assert.rejects(generateOriginalClip({config:{baseUrl:ENTERPRISE_AI_ORIGIN,apiKey:'mock-only-key',configId:'fixture',model:'seedance-2.0-mini',size:'720x1280',durationSeconds:5},prompt:'Fixture',seconds:5,
          reference:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=','base64'),onSubmitted:async()=>assert.fail('No submitted job')}),{code:'FISSION_SPEND_STAGE_NOT_ADAPTED'});
        await beginReferenceRun(value.taskId,workspace,hash,5);const journal=await openReferenceReviewJournal({...value,binding:hash});
        await assert.rejects(journal.execute('initial','lookup',hash,async()=>assert.fail('No new lookup')),{code:'FISSION_SPEND_STAGE_NOT_ADAPTED'});
      });
      assert.equal(posts,before);assert.deepEqual(await commitments(value),[]);assert.equal((await query('SELECT count(*)::int AS n FROM reference_review_requests WHERE task_id=$1',[value.taskId]))!.rows[0].n,0);
      const old=await withGenerationExecution(value.token,()=>generateOriginalClip({config:{baseUrl:ENTERPRISE_AI_ORIGIN,apiKey:'mock-only-key',configId:'fixture',model:'seedance-2.0-mini',size:'720x1280',durationSeconds:5},prompt:'Fixture',seconds:5,reference:Buffer.from('fixture'),existingJobId:'paid-existing',onSubmitted:async()=>assert.fail('Never resubmit historical job')}));
      assert.equal(old.providerJobId,'paid-existing');assert.equal(historicalReads,2);assert.equal(posts,before);
    });
    await t.test('changed source declarations and disabled accounts prevent new dispatch without price guessing',async()=>{
      const value=await task();await grant(value);await query('UPDATE enterprise_ai_configs SET runtime_revision=2 WHERE id=$1',[sources.get('storyboard')]);
      const before=posts,run=await scripted(value),result=await run();assert.equal(result.metadata?.errorCode,'FISSION_SPEND_STAGE_SOURCE_CHANGED');assert.equal(posts,before);assert.deepEqual(await commitments(value),[]);
      await query('UPDATE enterprise_ai_configs SET runtime_revision=1 WHERE id=$1',[sources.get('storyboard')]);
      const stopped=await task();await grant(stopped);await query('UPDATE fission_spend_accounts SET accept_reservations=false WHERE id=$1',[account.id]);
      const rejected=await(await scripted(stopped))();assert.equal(rejected.metadata?.errorCode,'FISSION_SPEND_ACCOUNT_UNAVAILABLE');assert.equal(posts,before);assert.deepEqual(await commitments(stopped),[]);
    });
  }finally{await dispose();}
});
