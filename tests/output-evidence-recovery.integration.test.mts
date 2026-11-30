import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { copyOutputCandidates } from '../apps/server/src/modules/output-candidate-repository.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { captureQualityResilience } from '../apps/server/src/infrastructure/quality-resilience.ts';
import { captureOutputRecoveryPolicy,validateOutputRecoveryPolicy } from '../apps/server/src/infrastructure/output-recovery-policy.ts';
import { claimOutputEvidence,finishOutputEvidence,releaseUnsubmittedEvidence,assertOutputEvidenceDispatch } from '../apps/server/src/modules/output-evidence-recovery.ts';
import { authorizeFissionSpendAccount,authorizeFissionTaskBudget,inheritFissionSpendRecovery } from '../apps/server/src/modules/fission-spend-commitments.ts';

test('recovery contracts are opt-in, immutable, bounded and never inflate old task allowances',()=>{
  assert.equal(validateOutputRecoveryPolicy({maxReviewCalls:15,qualityResilienceVersion:2}),undefined);
  const policy={maxReviewCalls:15,qualityResilienceVersion:2,outputRecoveryPolicy:captureOutputRecoveryPolicy(15)};
  assert.equal(validateOutputRecoveryPolicy(policy)?.maxTotalReviewCalls,18);
  for(const patch of [{maxTotalReviewCalls:19},{maxSupplementalCalls:4},{maxRoundsPerShot:2},{deadlineSeconds:3600},{evidenceMode:'continuous-video'}])
    assert.throws(()=>validateOutputRecoveryPolicy({...policy,outputRecoveryPolicy:{...policy.outputRecoveryPolicy,...patch}}));
  assert.throws(()=>validateOutputRecoveryPolicy({...policy,qualityResilienceVersion:1}));
});

test('supplement slots enforce shot/task limits, deadline and ownership without networking',{skip:!process.env.DATABASE_URL,timeout:90000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),admin=randomUUID(),hash='a'.repeat(64);
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('Network forbidden');});
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Recovery fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[workspace,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[admin,admin+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[admin,workspace]);
    const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'100',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:hash,enabled:true});
    const make=async(enrolled=true,recovery=true)=>{
      const taskId=randomUUID(),candidateId=randomUUID(),assetId=randomUUID(),token=randomUUID();
      const policy={version:1,maxReviewCalls:2,...captureQualityResilience([{shots:[1,2,3,4].map(index=>({index}))}],1),...(recovery?{outputRecoveryPolicy:captureOutputRecoveryPolicy(2)}:{})};
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,input_snapshot,created_by) VALUES($1,$2,'product-video','running',$3,$4,$5::jsonb,$6)",[taskId,workspace,randomUUID(),token,JSON.stringify({outputQualityPolicy:policy}),admin]);
      await query("INSERT INTO assets(id,workspace_id,storage_provider,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'s3','fixture',$3,'video','video/mp4',1,'ready')",[assetId,workspace,randomUUID()]);
      await query("INSERT INTO generation_output_candidates(id,workspace_id,task_id,variant_index,asset_id,binding,media_sha256,media) VALUES($1,$2,$3,1,$4,$5,$5,'{}'::jsonb)",[candidateId,workspace,taskId,assetId,hash]);
      if(enrolled)await authorizeFissionTaskBudget({workspaceId:workspace,taskId,actorId:admin,accountId:account.id,limit:'10',evidenceSha256:hash});
      const scope={workspaceId:workspace,taskId,candidateId};
      return{scope,token,claim:(shot:number,binding=hash)=>withGenerationExecution(token,()=>claimOutputEvidence(scope,shot,binding)),
        finish:(id:string,status:'succeeded'|'failed'|'unknown-execution'='succeeded')=>withGenerationExecution(token,()=>finishOutputEvidence(scope,{id,status,result:{fixture:true}}))};
    };
    await t.test('three slots across the whole task, one per shot, replay does not bill twice',async()=>{
      const value=await make();
      for(const shot of [1,2,3]){const claim=await value.claim(shot);await value.finish(claim.id);assert.equal((await value.claim(shot)).reused,true);}
      await assert.rejects(value.claim(4),{code:'OUTPUT_RECOVERY_BUDGET_EXHAUSTED'});
      await assert.rejects(value.claim(1,'b'.repeat(64)),{code:'OUTPUT_RECOVERY_BINDING_CHANGED'});
    });
    await t.test('same-slot concurrency admits one claimant, unknown execution blocks all new shots',async()=>{
      const value=await make();const outcomes=await Promise.allSettled([value.claim(1),value.claim(1)]);
      assert.equal(outcomes.filter(v=>v.status==='fulfilled').length,1);
      const success=outcomes.find(v=>v.status==='fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof value.claim>>>;
      await value.finish(success.value.id,'unknown-execution');
      await assert.rejects(value.claim(1),{code:'OUTPUT_RECOVERY_EXECUTION_UNKNOWN'});
      await assert.rejects(value.claim(2),{code:'OUTPUT_RECOVERY_EXECUTION_UNKNOWN'});
    });
    await t.test('old contract and missing cash enrollment cannot create paid supplemental slots',async()=>{
      const old=await make(true,false);await assert.rejects(old.claim(1),{code:'OUTPUT_RECOVERY_NOT_AUTHORIZED'});
      const unfunded=await make(false);await assert.rejects(unfunded.claim(1),{code:'OUTPUT_RECOVERY_CASH_AUTHORIZATION_REQUIRED'});
      assert.equal((await query('SELECT 1 FROM output_evidence_recovery_requests WHERE candidate_id=$1',[unfunded.scope.candidateId]))!.rowCount,0);
    });
    await t.test('absolute deadline survives reclaim and is checked again at cash dispatch',async()=>{
      const value=await make();const claim=await value.claim(1);
      await query("UPDATE output_evidence_recovery_runs SET deadline_at=now()-interval '1 second' WHERE candidate_id=$1",[value.scope.candidateId]);
      await assert.rejects(assertOutputEvidenceDispatch(workspace,value.scope.taskId,claim.id),{code:'OUTPUT_RECOVERY_DEADLINE_EXCEEDED'});
      await withGenerationExecution(value.token,()=>releaseUnsubmittedEvidence(value.scope,claim.id));
      await assert.rejects(value.claim(2),{code:'OUTPUT_RECOVERY_DEADLINE_EXCEEDED'});
      assert.equal((await query('SELECT status FROM output_evidence_recovery_runs WHERE candidate_id=$1',[value.scope.candidateId]))!.rows[0].status,'blocked');
    });
    await t.test('replaced owner cannot finish or replay an in-flight slot',async()=>{
      const value=await make();const claim=await value.claim(1),next=randomUUID();
      await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[value.scope.taskId,next]);
      await assert.rejects(value.finish(claim.id),{code:'GENERATION_EXECUTION_REPLACED'});
      await assert.rejects(()=>withGenerationExecution(next,()=>claimOutputEvidence(value.scope,1,hash)),{code:'OUTPUT_RECOVERY_EXECUTION_UNKNOWN'});
      assert.equal((await query('SELECT status FROM output_evidence_recovery_requests WHERE id=$1',[claim.id]))!.rows[0].status,'unknown-execution');
    });
    await t.test('foreign workspace cannot inspect or consume a slot',async()=>{
      const value=await make();await assert.rejects(()=>withGenerationExecution(value.token,()=>claimOutputEvidence({...value.scope,workspaceId:randomUUID()},1,hash)),{code:'GENERATION_EXECUTION_REPLACED'});
    });
    await t.test('confirmed retry inherits spent slots, original deadline and unresolved execution without copying charges',async()=>{
      const value=await make();const first=await value.claim(1);await value.finish(first.id);
      const unknown=await value.claim(2);await value.finish(unknown.id,'unknown-execution');
      await query("UPDATE output_evidence_recovery_requests SET cost_amount=1,cost_currency='USD' WHERE id=$1",[first.id]);
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[value.scope.taskId]);
      const target=randomUUID(),next=randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,input_snapshot,created_by) SELECT $2,workspace_id,task_type,'queued',$3,input_snapshot,created_by FROM generation_tasks WHERE id=$1",[value.scope.taskId,target,randomUUID()]);
      await withTransaction(async c=>{
        await inheritFissionSpendRecovery(c,{workspaceId:workspace,actorId:admin,fromTaskId:value.scope.taskId,toTaskId:target});
        await copyOutputCandidates(c,workspace,value.scope.taskId,target);
      });
      const copied=(await query('SELECT id FROM generation_output_candidates WHERE task_id=$1',[target]))!.rows[0];
      const runs=(await query('SELECT deadline_at FROM output_evidence_recovery_runs WHERE candidate_id=ANY($1::uuid[])',[[value.scope.candidateId,copied.id]]))!.rows;
      assert.equal(new Date(runs[0].deadline_at).toISOString(),new Date(runs[1].deadline_at).toISOString());
      const receipts=(await query('SELECT status,cost_amount,source_request_id FROM output_evidence_recovery_requests WHERE candidate_id=$1 ORDER BY shot_index',[copied.id]))!.rows;
      assert.equal(receipts.length,2);assert.equal(receipts[0].source_request_id,first.id);assert.equal(receipts[0].cost_amount,null);assert.equal(receipts[1].status,'unknown-execution');
      await query("UPDATE generation_tasks SET status='running',execution_token=$2 WHERE id=$1",[target,next]);
      const scope={workspaceId:workspace,taskId:target,candidateId:copied.id};
      assert.equal((await withGenerationExecution(next,()=>claimOutputEvidence(scope,1,hash))).reused,true);
      await assert.rejects(()=>withGenerationExecution(next,()=>claimOutputEvidence(scope,3,hash)),{code:'OUTPUT_RECOVERY_EXECUTION_UNKNOWN'});
    });
  }finally{await dispose();}
});
