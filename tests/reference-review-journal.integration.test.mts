import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { billingTestDatabase } from './billing-test-database.mts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { withTaskAccess } from '../apps/server/src/infrastructure/task-access-context.ts';
import { beginReferenceRun,assertReferenceRetryCloneable } from '../apps/server/src/modules/reference-analysis-runtime.ts';
import { openReferenceReviewJournal,referenceReviewFingerprint } from '../apps/server/src/modules/reference-review-journal.ts';
import { proofreadTranscript } from '../apps/server/src/skills/transcript-proofread/index.ts';
import { proofreadBinding } from '../apps/server/src/skills/transcript-proofread/checkpoint.ts';
import { lookupTranscriptReferences } from '../apps/server/src/skills/transcript-proofread/references.ts';
import { analysisRequestPolicy } from '../apps/server/src/infrastructure/ai-providers/analysis-policy.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';
import { observeChatUsage } from '../apps/server/src/infrastructure/ai-providers/chat-usage-observation.ts';

test('reference review records exact bounded stages and never resubmits unknown work',{skip:!process.env.DATABASE_URL,timeout:120000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),other=randomUUID();
  const binding=referenceReviewFingerprint({source:'fixture',configuration:'fixture'}),inputBinding=referenceReviewFingerprint({transcript:'原句'});
  const make=async()=>{
    const id=randomUUID(),token=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,parameters) VALUES($1,$2,'frame-analysis','running',$3,$4,'{\"analysisPipelineVersion\":3,\"referenceProofreadJournalVersion\":1}'::jsonb)",[id,workspace,randomUUID(),token]);
    await withGenerationExecution(token,()=>beginReferenceRun(id,workspace,'source-'+id,5));return {id,token};
  };
  const open=(task:{id:string},runBinding=binding)=>openReferenceReviewJournal({workspaceId:workspace,taskId:task.id,binding:runBinding});
  const model=()=>({status:'succeeded' as const,outputReferences:{structured:{corrections:[],issues:[]}},providerRequestId:'request-fixture',costAmountNumber:.03,costCurrency:'USD',metadata:{usageObservation:observeChatUsage({prompt_tokens:12,completion_tokens:8,total_tokens:20},'received')}});
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    await t.test('four phase-stage slots save responses before validation; owner replacement reuses without more calls',async()=>{
      const task=await make();let calls=0;const dates:string[]=[];
      for(let replay=0;replay<2;replay++){
        if(replay){task.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,task.token]);await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,'source-'+task.id,5));}
        await withGenerationExecution(task.token,async()=>{
          const journal=await open(task);dates.push(journal.now().toISOString());
          for(const phase of ['initial','repaired'] as const){
            const lookup=await journal.execute(phase,'lookup',inputBinding,async()=>{calls++;return {status:'no-evidence',items:[]};});assert.equal(lookup.reused,Boolean(replay));
            const saved=await journal.execute(phase,'model',inputBinding,async()=>{calls++;return model();});assert.equal(saved.result.status,'succeeded');assert.equal(saved.reused,Boolean(replay));
          }
        });
      }
      assert.equal(calls,4);assert.equal(dates[0],dates[1]);
      const rows=(await query('SELECT stage,status,cost_amount,cost_currency,result FROM reference_review_requests WHERE task_id=$1 ORDER BY stage,phase',[task.id]))!.rows;
      assert.equal(rows.length,4);assert.ok(rows.filter(r=>r.stage==='model').every(r=>r.cost_amount==='0.03'&&r.cost_currency==='USD'));
      assert.ok(rows.filter(r=>r.stage==='lookup').every(r=>r.cost_amount===null));
      assert.ok(rows.filter(r=>r.stage==='model').every(r=>r.result.metadata.usageObservation.totalTokens===20));
    });
    await t.test('changed input, configuration, phase ordering and expired parent do not grant another POST',async()=>{
      const task=await make();let calls=0;
      await withGenerationExecution(task.token,async()=>{
        const journal=await open(task);
        await assert.rejects(()=>journal.execute('repaired','lookup',inputBinding,async()=>{calls++;return {};}),{code:'REFERENCE_REVIEW_ORDER_INVALID'});
        await journal.execute('initial','model',inputBinding,async()=>{calls++;return model();});
        await assert.rejects(()=>journal.execute('initial','model',referenceReviewFingerprint('changed'),async()=>{calls++;return model();}),{code:'REFERENCE_REVIEW_INPUT_CHANGED'});
        await assert.rejects(()=>open(task,referenceReviewFingerprint('new config')),{code:'REFERENCE_REVIEW_BINDING_CHANGED'});
        await query("UPDATE reference_analysis_runs SET deadline_at=now()-interval '1 second' WHERE task_id=$1",[task.id]);
        await assert.rejects(()=>open(task),{code:'REFERENCE_REVIEW_LEASE_LOST'});
      });assert.equal(calls,1);
    });
    await t.test('lost lookup response blocks the model and both phases even if prompt changes',async()=>{
      const task=await make();let calls=0;
      await withGenerationExecution(task.token,async()=>{
        const journal=await open(task);
        await assert.rejects(()=>journal.execute('initial','lookup',inputBinding,async()=>{calls++;throw new HttpError(409,'REFERENCE_LOOKUP_EXECUTION_UNKNOWN');}),{code:'REFERENCE_LOOKUP_EXECUTION_UNKNOWN'});
        await assert.rejects(()=>journal.execute('initial','model',inputBinding,async()=>{calls++;return model();}),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});
        await assert.rejects(()=>open(task),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});
      });assert.equal(calls,1);
    });
    await t.test('model timeout and empty response never become a retry permission',async()=>{
      for(const errorCode of ['AI_PROVIDER_TIMEOUT','AI_PROVIDER_EMPTY_CONTENT','AI_PROVIDER_RETRYABLE_ERROR']){
        const task=await make();let calls=0;
        await withGenerationExecution(task.token,async()=>{
          const journal=await open(task);
          await assert.rejects(()=>journal.execute('initial','model',inputBinding,async()=>{calls++;return {status:'failed',metadata:{errorCode}};}),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});
          await assert.rejects(()=>open(task),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});
        });assert.equal(calls,1);
      }
    });
    await t.test('known provider rejection and malformed successful output keep reusable receipts',async()=>{
      for(const result of [{status:'failed',metadata:{errorCode:'AI_PROVIDER_HTTP_ERROR',httpStatus:403}},{...model(),outputReferences:{structured:{invalid:true}}}]){
        const task=await make();let calls=0;
        await withGenerationExecution(task.token,async()=>{for(let replay=0;replay<2;replay++){
          const journal=await open(task),saved=await journal.execute('initial','model',inputBinding,async()=>{calls++;return result;});assert.equal(saved.result.status,result.status);
        }});assert.equal(calls,1);
      }
    });
    await t.test('replacement during request cannot save and is durably quarantined by successor',async()=>{
      const task=await make();let calls=0;const replacement=randomUUID();
      await assert.rejects(()=>withGenerationExecution(task.token,async()=>{
        const journal=await open(task);await journal.execute('initial','model',inputBinding,async()=>{calls++;await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,replacement]);return model();});
      }),{code:'GENERATION_EXECUTION_REPLACED'});
      task.token=replacement;await withGenerationExecution(task.token,()=>beginReferenceRun(task.id,workspace,'source-'+task.id,5));
      await assert.rejects(()=>withGenerationExecution(task.token,()=>open(task)),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});
      assert.equal((await query('SELECT status,result FROM reference_review_requests WHERE task_id=$1',[task.id]))!.rows[0].status,'unknown-execution');assert.equal(calls,1);
    });
    await t.test('workspace mismatch, revocation and missing task policy cannot call operations',async()=>{
      const task=await make();
      await assert.rejects(()=>withGenerationExecution(task.token,()=>openReferenceReviewJournal({workspaceId:other,taskId:task.id,binding})),{code:'GENERATION_EXECUTION_REPLACED'});
      await assert.rejects(()=>withTaskAccess(async()=>{throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED');},()=>withGenerationExecution(task.token,()=>open(task))),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      await query("UPDATE generation_tasks SET parameters='{}'::jsonb WHERE id=$1",[task.id]);await assert.rejects(()=>withGenerationExecution(task.token,()=>open(task)),{code:'REFERENCE_REVIEW_POLICY_INVALID'});
    });
    await t.test('clone retries cannot reset an existing reference run or cross workspace',async()=>{
      const task=await make();
      await assert.rejects(()=>withTransaction(c=>assertReferenceRetryCloneable(c,workspace,task.id)),{code:'REFERENCE_RETRY_REQUIRES_ORIGINAL_TASK'});
      await assert.rejects(()=>withTransaction(c=>assertReferenceRetryCloneable(c,other,task.id)),{code:'TASK_NOT_FOUND'});
      await query("UPDATE generation_tasks SET parameters='{}'::jsonb WHERE id=$1",[task.id]);
      await withTransaction(c=>assertReferenceRetryCloneable(c,workspace,task.id));
      await query("UPDATE generation_tasks SET parameters='{\"analysisPipelineVersion\":3}'::jsonb WHERE id=$1",[task.id]);
      await query('DELETE FROM reference_analysis_runs WHERE task_id=$1',[task.id]);
      await withTransaction(c=>assertReferenceRetryCloneable(c,workspace,task.id));
    });
    await t.test('same-owner concurrency and revocation after lookup never issue a second operation',async()=>{
      const task=await make();let calls=0;
      await withGenerationExecution(task.token,async()=>{
        const journal=await open(task);let release!:()=>void;const waiting=new Promise<void>(resolve=>{release=resolve;});
        let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});
        const first=journal.execute('initial','lookup',inputBinding,async()=>{calls++;entered();await waiting;return {status:'no-evidence',items:[]};});
        await started;
        try{await assert.rejects(()=>journal.execute('initial','model',inputBinding,async()=>{calls++;return model();}),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});}
        finally{release();await first;}
        await assert.rejects(()=>withTaskAccess(async()=>{throw new HttpError(403,'TASK_ENTERPRISE_ACCESS_REVOKED');},()=>journal.execute('initial','model',inputBinding,async()=>{calls++;return model();})),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});
      });assert.equal(calls,1);
    });
    await t.test('new proofread binding is stable across JSONB ordering, legacy bindings unchanged',()=>{
      const a={workspaceId:workspace,taskId:randomUUID(),transcript:{text:'原句',segments:[{start:0,end:1,text:'原句'}]},product:{title:'水杯',id:'id'}};
      const b={...a,product:{id:'id',title:'水杯'},transcript:{segments:[{text:'原句',end:1,start:0}],text:'原句'}};
      assert.equal(proofreadBinding(a,'m','c',[],true),proofreadBinding(b,'m','c',[],true));
      assert.notEqual(proofreadBinding(a,'m','c',[]),proofreadBinding(b,'m','c',[]));
      assert.equal(analysisRequestPolicy('transcript-proofread',{referenceReviewRequestJournalVersion:1})?.maxRetries,0);
    });
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_ledger'))!.rows[0].n,0);
  }finally{await dispose();}
});

test('strict reference lookup differentiates unknown transport from known rejection and freezes time',async()=>{
  const input={workspaceId:'fixture',taskId:'fixture',transcript:{segments:[{start:0,end:1,text:'原句'}]}},config={enabled:true,baseUrl:'http://fixture.invalid',endpoint:'/responses',apiKey:'private',model:'fixture',timeoutMs:1000,maxRetries:0,source:'workspace' as const};
  let posts=0;
  await assert.rejects(()=>lookupTranscriptReferences(input,config,async()=>{posts++;throw new Error('lost');},{strictExecution:true}),{code:'REFERENCE_LOOKUP_EXECUTION_UNKNOWN'});
  const failed=await lookupTranscriptReferences(input,config,async()=>{posts++;return new Response('{}',{status:403});},{strictExecution:true});assert.equal(failed.status,'failed');
  const result=await lookupTranscriptReferences(input,config,async(_url,options)=>{
    posts++;assert.equal(options?.redirect,'error');assert.ok(String(options?.body).includes('2026-11-27T00:00:00.000Z'));return Response.json({output:[]});
  },{strictExecution:true,now:()=>new Date('2026-11-27T00:00:00Z')});assert.equal(result.status,'no-evidence');assert.equal(posts,3);
  await assert.rejects(()=>proofreadTranscript(input,{provider:{name:'fixture',capabilities:{taskTypes:[]},generate:async()=>{throw new HttpError(409,'REFERENCE_REVIEW_EXECUTION_UNKNOWN');}},rethrow:()=>true}),{code:'REFERENCE_REVIEW_EXECUTION_UNKNOWN'});
});
