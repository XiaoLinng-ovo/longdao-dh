import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { withTaskAccess } from '../apps/server/src/infrastructure/task-access-context.ts';
import { spendAmount,spendAggregateAmount,spendAmountText } from '../apps/server/src/infrastructure/fission-spend-money.ts';
import { authorizeFissionSpendAccount,authorizeFissionTaskBudget,reserveFissionSpend,startFissionSpendDispatch,markFissionSpendUnknown,
  releaseUnsubmittedFissionSpend,releaseStoppedFissionSpend,readFissionSpendBudget,reconcileFissionSpend,linkFissionSpendRecovery,identifyFissionSpendRequest } from '../apps/server/src/modules/fission-spend-commitments.ts';

test('spend money preserves exact decimals and rejects guessed monetary inputs',()=>{
  assert.equal(spendAmountText(spendAmount('0.000000000001')+spendAmount('999999999999999999.000000000001')),'999999999999999999.000000000002');
  for(const value of [0,0.1,NaN,null,undefined,'01','1e-2','-0','0.0000000000001','1\n',' 1','1.','9'.repeat(19)])assert.throws(()=>spendAmount(value));
  assert.equal(spendAmountText(spendAmount('0')),'0.000000000000');
  assert.equal(spendAmountText(spendAggregateAmount('1999999999999999998.000000000002')),'1999999999999999998.000000000002');
  assert.throws(()=>spendAmount('1999999999999999998.000000000002'),'aggregate capacity must not expand single-request authority');
});

test('fission monetary commitments enforce dual budgets, immutable evidence and uncertain occupancy',{skip:!process.env.DATABASE_URL,timeout:180000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),sibling=randomUUID(),otherOrg=randomUUID(),otherWorkspace=randomUUID(),admin=randomUUID(),reader=randomUUID();
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('Network forbidden in monetary state tests');});
  const digest='a'.repeat(64),supplier='b'.repeat(64),basis='c'.repeat(64),evidence='d'.repeat(64);
  const error=(code:string)=>(value:unknown)=>!!value&&typeof value==='object'&&'code'in value&&value.code===code;
  const makeTask=async(scope=workspace,status='running')=>{
    const id=randomUUID(),token=randomUUID();
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,execution_token,created_by,input_snapshot) VALUES($1,$2,'storyboard',$3,$4,$5,$6,'{}'::jsonb)",[id,scope,status,randomUUID(),token,admin]);
    return {id,token,workspaceId:scope,taskId:id};
  };
  const account=async(limit:string,curr='USD',scope=workspace)=>authorizeFissionSpendAccount({workspaceId:scope,actorId:admin,currency:curr,limit,validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:evidence,enabled:true});
  const budget=async(task:Awaited<ReturnType<typeof makeTask>>,accountId:string,limit:string)=>authorizeFissionTaskBudget({...task,actorId:admin,accountId,limit,evidenceSha256:evidence});
  const reserve=async(task:Awaited<ReturnType<typeof makeTask>>,value:string,overrides:Partial<Parameters<typeof reserveFissionSpend>[0]>={})=>withGenerationExecution(task.token,()=>reserveFissionSpend({...task,requestKey:randomUUID(),stage:'script',binding:digest,amount:value,currency:'USD',costBasisSha256:basis,supplierAccountSha256:supplier,...overrides}));
  try {
    for(const id of [org,otherOrg])await query("INSERT INTO organizations(id,name) VALUES($1,'Spend fixture')",[id]);
    for(const [id,organization]of [[workspace,org],[sibling,org],[otherWorkspace,otherOrg]])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Spend fixture')",[id,organization]);
    for(const id of [admin,reader])await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Spend fixture')",[id,id+'@fixture.invalid']);
    for(const scope of [workspace,sibling,otherWorkspace])await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[admin,scope]);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[reader,workspace]);
    const usd=await account('1.000000000001');
    await t.test('authorizations are explicit, scoped, versioned and empty after migration',async()=>{
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_spend_commitments'))!.rows[0].n,0);
      await assert.rejects(authorizeFissionSpendAccount({workspaceId:workspace,actorId:reader,currency:'USD',limit:'99',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:1,evidenceSha256:evidence,enabled:true}),error('FISSION_SPEND_ADMIN_REQUIRED'));
      await query("UPDATE memberships SET role='platform_admin' WHERE workspace_id=$1 AND user_id=$2",[workspace,reader]);
      await assert.rejects(authorizeFissionSpendAccount({workspaceId:workspace,actorId:reader,currency:'USD',limit:'99',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:1,evidenceSha256:evidence,enabled:true}),error('FISSION_SPEND_ADMIN_REQUIRED'),'membership label alone must not grant platform authority');
      await query("UPDATE memberships SET role='brand_operator' WHERE workspace_id=$1 AND user_id=$2",[workspace,reader]);
      await assert.rejects(account('100'),error('FISSION_SPEND_AUTHORIZATION_CHANGED'));
      const task=await makeTask();
      await assert.rejects(reserve(task,'0.1'),error('FISSION_SPEND_BUDGET_REQUIRED'));
      await assert.rejects(budget(task,usd.id,'2'),error('FISSION_SPEND_ACCOUNT_UNAVAILABLE'));
      await assert.rejects(budget(await makeTask(otherWorkspace),usd.id,'0.5'),error('FISSION_SPEND_ACCOUNT_UNAVAILABLE'));
      const other=await makeTask(otherWorkspace);
      await assert.rejects(query('INSERT INTO fission_spend_budgets(workspace_id,account_id,root_task_id,limit_amount,authorization_ref_sha256) VALUES($1,$2,$3,1,$4)',[otherWorkspace,usd.id,other.id,evidence]),error('23503'));
      await assert.rejects(query("UPDATE fission_spend_accounts SET currency='EUR' WHERE id=$1",[usd.id]));
      const id=await budget(task,usd.id,'0.5');assert.equal(await budget(task,usd.id,'0.5000'),id);
      await assert.rejects(budget(task,usd.id,'0.6'),error('FISSION_SPEND_TASK_AUTHORIZATION_CHANGED'));
    });
    await t.test('concurrent same-task reservations cannot read the same remaining allowance',async()=>{
      const task=await makeTask();await budget(task,usd.id,'0.5');
      const attempts=await Promise.allSettled([reserve(task,'0.3'),reserve(task,'0.3')]);
      assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
      assert.equal(attempts.filter(r=>r.status==='rejected'&&error('FISSION_SPEND_TASK_EXHAUSTED')(r.reason)).length,1);
      const held=attempts.find(r=>r.status==='fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof reserve>>>;
      await withGenerationExecution(task.token,()=>releaseUnsubmittedFissionSpend({...task,id:held.value.id,evidenceSha256:evidence}));
    });
    await t.test('enterprise allowance serializes reservations across separate workspace tasks',async()=>{
      const a=await makeTask(),b=await makeTask(sibling);await budget(a,usd.id,'1');await budget(b,usd.id,'1');
      const values=await Promise.allSettled([reserve(a,'0.6'),reserve(b,'0.6')]);
      assert.equal(values.filter(r=>r.status==='fulfilled').length,1);
      assert.equal(values.filter(r=>r.status==='rejected'&&error('FISSION_SPEND_ENTERPRISE_EXHAUSTED')(r.reason)).length,1);
      const index=values.findIndex(r=>r.status==='fulfilled'),value=values[index] as PromiseFulfilledResult<Awaited<ReturnType<typeof reserve>>>;
      const task=index===0?a:b;
      await withGenerationExecution(task.token,()=>releaseUnsubmittedFissionSpend({...task,id:value.value.id,evidenceSha256:evidence}));
    });
    await t.test('one request key is idempotent and cannot be reused for changed request or price',async()=>{
      const task=await makeTask();await budget(task,usd.id,'0.5');const key=randomUUID(),first=await reserve(task,'0.1',{requestKey:key});
      const same=await reserve(task,'0.1000',{requestKey:key});assert.equal(same.id,first.id);assert.equal(same.reused,true);
      for(const change of [{amount:'0.2'},{stage:'audit' as const},{binding:'e'.repeat(64)},{supplierAccountSha256:'f'.repeat(64)},{costBasisSha256:evidence}])await assert.rejects(reserve(task,'0.1',{requestKey:key,...change}),error('FISSION_SPEND_REQUEST_CHANGED'));
      await withGenerationExecution(task.token,()=>releaseUnsubmittedFissionSpend({...task,id:first.id,evidenceSha256:evidence}));
      assert.equal((await reserve(task,'0.1',{requestKey:key})).status,'released');
      await assert.rejects(withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:first.id})),error('FISSION_SPEND_ALREADY_DISPATCHED'));
    });
    await t.test('unknown dispatch remains occupied after cancellation and never frees by timeout',async()=>{
      const task=await makeTask();await budget(task,usd.id,'0.4');const held=await reserve(task,'0.4');
      await withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id}));
      await assert.rejects(withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id})),error('FISSION_SPEND_ALREADY_DISPATCHED'));
      await withGenerationExecution(task.token,()=>identifyFissionSpendRequest({...task,id:held.id,providerRequestId:'supplier-request-unknown'}));
      await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[task.id]);
      await markFissionSpendUnknown({...task,id:held.id});await markFissionSpendUnknown({...task,id:held.id});
      assert.equal((await query('SELECT status,reserved_amount FROM fission_spend_commitments WHERE id=$1',[held.id]))!.rows[0].status,'unknown-execution');
      await assert.rejects(withGenerationExecution(task.token,()=>releaseUnsubmittedFissionSpend({...task,id:held.id,evidenceSha256:evidence})),error('GENERATION_EXECUTION_REPLACED'));
      const settle={...task,id:held.id,actorId:admin,providerRequestId:'supplier-request-unknown',amount:'0.125000000001',currency:'USD',evidenceSha256:evidence};
      await query("UPDATE organizations SET status='suspended' WHERE id=$1",[org]);
      assert.deepEqual(await reconcileFissionSpend(settle),{reused:false,ceilingBreached:false});
      assert.deepEqual(await reconcileFissionSpend(settle),{reused:true,ceilingBreached:false});
      const report=await readFissionSpendBudget({...task,actorId:admin});
      assert.equal(report.taskOccupied,'0.125000000001');assert.equal(report.taskRemaining,'0.274999999999');
      assert.equal(report.supplierCeilingVerified,false);assert.equal(report.budgetEnforcedAcrossPipeline,false);
      await query("UPDATE organizations SET status='active' WHERE id=$1",[org]);
      await assert.rejects(reconcileFissionSpend({...settle,amount:'0.12'}),error('FISSION_SPEND_SETTLEMENT_CHANGED'));
      await assert.rejects(reconcileFissionSpend({...settle,workspaceId:otherWorkspace,taskId:(await makeTask(otherWorkspace)).id}),error('FISSION_SPEND_BUDGET_REQUIRED'));
    });
    await t.test('old owner, revoked access and disabled authorization cannot dispatch held requests',async()=>{
      const task=await makeTask();await budget(task,usd.id,'0.4');const held=await reserve(task,'0.1'),old=task.token;
      task.token=randomUUID();await query('UPDATE generation_tasks SET execution_token=$2 WHERE id=$1',[task.id,task.token]);
      await assert.rejects(withGenerationExecution(old,()=>startFissionSpendDispatch({...task,id:held.id})),error('GENERATION_EXECUTION_REPLACED'));
      await assert.rejects(withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id})),error('FISSION_SPEND_OWNER_CHANGED'));
      const key=(await query('SELECT request_key FROM fission_spend_commitments WHERE id=$1',[held.id]))!.rows[0].request_key;
      await reserve(task,'0.1',{requestKey:key});
      await assert.rejects(withTaskAccess(async()=>{throw Object.assign(new Error('revoked'),{code:'TASK_ENTERPRISE_ACCESS_REVOKED'});},()=>withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id}))),error('TASK_ENTERPRISE_ACCESS_REVOKED'));
      await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'1',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:1,evidenceSha256:evidence,enabled:false});
      await assert.rejects(withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id})),error('FISSION_SPEND_ACCOUNT_UNAVAILABLE'));
      await withGenerationExecution(task.token,()=>releaseUnsubmittedFissionSpend({...task,id:held.id,evidenceSha256:evidence}));
      await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'1.000000000001',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:2,evidenceSha256:evidence,enabled:true});
    });
    await t.test('cancelled tasks release only undispatched holds, never uncertain work',async()=>{
      const task=await makeTask();await budget(task,usd.id,'0.2');const a=await reserve(task,'0.1'),b=await reserve(task,'0.1');
      await withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:b.id}));
      await assert.rejects(releaseStoppedFissionSpend({...task,actorId:admin,evidenceSha256:evidence}),error('FISSION_SPEND_TASK_NOT_STOPPED'));
      await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[task.id]);
      assert.equal(await releaseStoppedFissionSpend({...task,actorId:admin,evidenceSha256:evidence}),1);
      assert.equal(await releaseStoppedFissionSpend({...task,actorId:admin,evidenceSha256:evidence}),0);
      await markFissionSpendUnknown({...task,id:b.id});
      assert.equal((await query('SELECT status FROM fission_spend_commitments WHERE id=$1',[a.id]))!.rows[0].status,'released');
      assert.equal((await readFissionSpendBudget({...task,actorId:admin})).taskOccupied,'0.100000000000');
      await reconcileFissionSpend({...task,id:b.id,actorId:admin,providerRequestId:'supplier-cancelled-final',amount:'0',currency:'USD',evidenceSha256:evidence});
    });
    await t.test('currency separation, reduced authorization, expiration and suspended enterprise fence dispatch',async()=>{
      const eur=await account('0.5','EUR'),task=await makeTask();await budget(task,eur.id,'0.5');
      await assert.rejects(reserve(task,'0.1'),error('FISSION_SPEND_CURRENCY_CHANGED'));
      const held=await reserve(task,'0.3',{currency:'EUR'});
      await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'EUR',limit:'0.2',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:1,evidenceSha256:evidence,enabled:true});
      await assert.rejects(withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id})),error('FISSION_SPEND_AUTHORIZATION_REDUCED'));
      await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'EUR',limit:'0.5',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:2,evidenceSha256:evidence,enabled:true});
      await query("UPDATE fission_spend_accounts SET valid_until=now()-interval '1 second' WHERE id=$1",[eur.id]);
      await assert.rejects(withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id})),error('FISSION_SPEND_ACCOUNT_UNAVAILABLE'));
      await query("UPDATE fission_spend_accounts SET valid_until=now()+interval '1 hour' WHERE id=$1",[eur.id]);
      await query("UPDATE organizations SET status='suspended' WHERE id=$1",[org]);
      await assert.rejects(withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id})),error('FISSION_SPEND_ENTERPRISE_INACTIVE'));
      await assert.rejects(reserve(task,'0.1',{currency:'EUR'}),error('FISSION_SPEND_ENTERPRISE_INACTIVE'));
      await query("UPDATE organizations SET status='active' WHERE id=$1",[org]);
      await withGenerationExecution(task.token,()=>releaseUnsubmittedFissionSpend({...task,id:held.id,evidenceSha256:evidence}));
    });
    await t.test('recovery shares the root task allowance and cannot replay an inherited paid reservation',async()=>{
      const task=await makeTask();await budget(task,usd.id,'0.3');const key=randomUUID(),held=await reserve(task,'0.3',{requestKey:key});
      await withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id}));await markFissionSpendUnknown({...task,id:held.id});
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[task.id]);const next=await makeTask(workspace,'queued');
      await linkFissionSpendRecovery({workspaceId:workspace,fromTaskId:task.id,toTaskId:next.id,actorId:admin});
      await query("UPDATE generation_tasks SET status='running' WHERE id=$1",[next.id]);
      await assert.rejects(reserve(next,'0.3',{requestKey:key}),error('FISSION_SPEND_INHERITED_REQUEST'));
      await assert.rejects(reserve(next,'0.000000000001'),error('FISSION_SPEND_TASK_EXHAUSTED'));
      await reconcileFissionSpend({...task,id:held.id,actorId:admin,providerRequestId:'supplier-recovery-settled',amount:'0',currency:'USD',evidenceSha256:evidence});
      const newOne=await reserve(next,'0.000000000001');await withGenerationExecution(next.token,()=>releaseUnsubmittedFissionSpend({...next,id:newOne.id,evidenceSha256:evidence}));
    });
    await t.test('one real supplier request cannot be charged to two independent reservations',async()=>{
      const eur=(await query("SELECT id FROM fission_spend_accounts WHERE organization_id=$1 AND currency='EUR'",[org]))!.rows[0];
      const task=await makeTask();await budget(task,eur.id,'0.1');
      const a=await reserve(task,'0.01',{currency:'EUR'}),b=await reserve(task,'0.01',{currency:'EUR'});
      for(const value of [a,b])await withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:value.id}));
      const proof={...task,actorId:admin,providerRequestId:'supplier-one-request-only',amount:'0.005',currency:'EUR',evidenceSha256:evidence};
      await reconcileFissionSpend({...proof,id:a.id});
      await assert.rejects(reconcileFissionSpend({...proof,id:b.id}),error('23505'));
      assert.equal((await query('SELECT status,settled_amount FROM fission_spend_commitments WHERE id=$1',[b.id]))!.rows[0].status,'dispatching','duplicate invoice conflict must roll back settlement');
      await assert.rejects(reconcileFissionSpend({...proof,id:b.id,currency:'USD'}),error('FISSION_SPEND_CURRENCY_CHANGED'));
      await assert.rejects(withGenerationExecution(task.token,()=>identifyFissionSpendRequest({...task,id:b.id,providerRequestId:'sk-secret-request'})),error('FISSION_SPEND_REQUEST_ID_INVALID'));
      await markFissionSpendUnknown({...task,id:b.id});
    });
    await t.test('actual spend above a declared ceiling remains visible and blocks subsequent work',async()=>{
      const task=await makeTask();await budget(task,usd.id,'0.8');const held=await reserve(task,'0.1');
      await withGenerationExecution(task.token,()=>startFissionSpendDispatch({...task,id:held.id}));
      const settled=await reconcileFissionSpend({...task,id:held.id,actorId:admin,providerRequestId:'supplier-overrun-real',amount:'0.900000000001',currency:'USD',evidenceSha256:evidence});
      assert.equal(settled.ceilingBreached,true);
      assert.equal((await query('SELECT settled_amount FROM fission_spend_commitments WHERE id=$1',[held.id]))!.rows[0].settled_amount,'0.900000000001');
      await assert.rejects(reserve(task,'0.01'),error('FISSION_SPEND_ENTERPRISE_EXHAUSTED'));
      await assert.rejects(query('DELETE FROM fission_spend_commitments WHERE id=$1',[held.id]));
      await assert.rejects(query("UPDATE fission_spend_events SET event_type='released' WHERE commitment_id=$1",[held.id]));
      await assert.rejects(query("UPDATE fission_spend_commitments SET settled_amount=0 WHERE id=$1",[held.id]));
    });
    assert.equal((await query('SELECT count(*)::int AS n FROM billing_reservations WHERE task_id IN (SELECT task_id FROM fission_spend_task_links)'))!.rows[0].n,0,'supplier allowance is not platform credit accounting');
  } finally {await dispose();}
});
