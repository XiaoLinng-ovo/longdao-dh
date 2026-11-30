import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { inheritFissionSpendRecovery,authorizeFissionSpendAccount,authorizeFissionTaskBudget } from '../apps/server/src/modules/fission-spend-commitments.ts';
import { copyShotAttempts } from '../apps/server/src/modules/original-shot-attempts.ts';

test('retry transaction inherits only the existing grant and shot copies cannot silently drop budgets',{skip:!process.env.DATABASE_URL,timeout:60000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),other=randomUUID(),admin=randomUUID(),owner=randomUUID(),stranger=randomUUID();
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('Recovery linkage must never call models');});
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Recovery fixture')",[org]);
    for(const id of [workspace,other])await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[id,org]);
    for(const id of [admin,owner,stranger])await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[id,id+'@fixture.invalid']);
    for(const [id,role]of [[admin,'tenant_admin'],[owner,'brand_operator'],[stranger,'brand_operator']])await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)',[id,workspace,role]);
    const evidence='a'.repeat(64),until=new Date(Date.now()+3600000).toISOString();
    const account=await authorizeFissionSpendAccount({workspaceId:workspace,actorId:admin,currency:'USD',limit:'1',validUntil:until,expectedRevision:0,evidenceSha256:evidence,enabled:true});
    const task=async(status='queued',scope=workspace,creator=owner,snapshot:unknown={frozen:'fixture'})=>{
      const id=randomUUID();await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by,input_snapshot) VALUES($1,$2,'product-video',$3,$4,$5,$6::jsonb)",[id,scope,status,randomUUID(),creator,JSON.stringify(snapshot)]);return id;
    };
    const from=await task();const budget=await authorizeFissionTaskBudget({workspaceId:workspace,taskId:from,actorId:admin,accountId:account.id,limit:'0.4',evidenceSha256:evidence});
    await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[from]);
    const scope=(toTaskId:string,actorId=owner)=>({workspaceId:workspace,fromTaskId:from,toTaskId,actorId});
    await t.test('unbudgeted history stays unbudgeted and does not require a new grant',async()=>{
      const old=await task('failed'),next=await task();
      assert.equal(await withTransaction(c=>inheritFissionSpendRecovery(c,{...scope(next),fromTaskId:old})),null);
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_spend_task_links WHERE task_id=$1',[next]))!.rows[0].n,0);
    });
    await t.test('owner preserves the exact grant inside the transaction, idempotently, without admin power to create budgets',async()=>{
      const next=await task();
      assert.equal(await withTransaction(c=>inheritFissionSpendRecovery(c,scope(next))),budget);
      assert.equal(await withTransaction(c=>inheritFissionSpendRecovery(c,scope(next))),budget);
      const link=(await query('SELECT budget_id FROM fission_spend_task_links WHERE task_id=$1',[next]))!.rows[0];assert.equal(link.budget_id,budget);
      assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE resource_id=$1 AND action='fission.spend.recovery-link' AND details->>'inheritedAuthorization'='true'",[next]))!.rows[0].n,1);
      await assert.rejects(authorizeFissionTaskBudget({workspaceId:workspace,taskId:await task(),actorId:owner,accountId:account.id,limit:'1',evidenceSha256:evidence}),{code:'FISSION_SPEND_ADMIN_REQUIRED'});
    });
    await t.test('different owner, scope, frozen input, target status or already independent budget is rejected',async()=>{
      const next=await task();await assert.rejects(withTransaction(c=>inheritFissionSpendRecovery(c,scope(next,stranger))),{code:'FISSION_SPEND_RECOVERY_CHANGED'});
      for(const target of [await task('running'),await task('queued',other),await task('queued',workspace,stranger),await task('queued',workspace,owner,{frozen:'changed'})])
        await assert.rejects(withTransaction(c=>inheritFissionSpendRecovery(c,scope(target))),{code:'FISSION_SPEND_RECOVERY_CHANGED'});
      const independent=await task();await authorizeFissionTaskBudget({workspaceId:workspace,taskId:independent,actorId:admin,accountId:account.id,limit:'0.2',evidenceSha256:evidence});
      await assert.rejects(withTransaction(c=>inheritFissionSpendRecovery(c,scope(independent))),{code:'FISSION_SPEND_RECOVERY_CHANGED'});
    });
    await t.test('revoked actors and forged platform role cannot inherit, while actual scoped admins can',async()=>{
      await query("UPDATE memberships SET status='disabled' WHERE workspace_id=$1 AND user_id=$2",[workspace,owner]);
      await assert.rejects(withTransaction(c=>inheritFissionSpendRecovery(c,scope(randomUUID()))),{code:'FISSION_SPEND_RECOVERY_ACTOR_REQUIRED'});
      await query("UPDATE memberships SET status='active',role='platform_admin' WHERE workspace_id=$1 AND user_id=$2",[workspace,owner]);
      await assert.rejects(withTransaction(c=>inheritFissionSpendRecovery(c,scope(randomUUID()))),{code:'FISSION_SPEND_RECOVERY_ACTOR_REQUIRED'});
      await query("UPDATE memberships SET role='brand_operator' WHERE workspace_id=$1 AND user_id=$2",[workspace,owner]);
      const next=await task();assert.equal(await withTransaction(c=>inheritFissionSpendRecovery(c,scope(next,admin))),budget);
    });
    await t.test('transaction rollback removes the copied linkage and shot copy without shared budget fails before inserts',async()=>{
      const next=await task();
      await assert.rejects(withTransaction(async c=>{await inheritFissionSpendRecovery(c,scope(next));throw new Error('FIXTURE_ABORT');}),/FIXTURE_ABORT/);
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_spend_task_links WHERE task_id=$1',[next]))!.rows[0].n,0);
      await assert.rejects(withTransaction(c=>copyShotAttempts(c,from,next)),{code:'FISSION_SPEND_RECOVERY_LINK_REQUIRED'});
      await withTransaction(async c=>{await inheritFissionSpendRecovery(c,scope(next));await copyShotAttempts(c,from,next);});
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_spend_budgets WHERE root_task_id=$1',[next]))!.rows[0].n,0,'recovery never mints a budget');
    });
    await t.test('automatic inheritance rejects missing frozen input and inactive enterprise without changing grants',async()=>{
      const missing=await task('queued',workspace,owner,null),next=await task('queued',workspace,owner,null);
      await authorizeFissionTaskBudget({workspaceId:workspace,taskId:missing,actorId:admin,accountId:account.id,limit:'0.1',evidenceSha256:evidence});
      await query("UPDATE generation_tasks SET status='failed' WHERE id=$1",[missing]);
      await assert.rejects(withTransaction(c=>inheritFissionSpendRecovery(c,{...scope(next),fromTaskId:missing})),{code:'FISSION_SPEND_RECOVERY_CHANGED'});
      await query("UPDATE organizations SET status='suspended' WHERE id=$1",[org]);
      try{await assert.rejects(withTransaction(c=>inheritFissionSpendRecovery(c,scope(next))),{code:'FISSION_SPEND_RECOVERY_ACTOR_REQUIRED'});}
      finally{await query("UPDATE organizations SET status='active' WHERE id=$1",[org]);}
      assert.equal((await query('SELECT count(*)::int AS n FROM fission_spend_task_links WHERE task_id=$1',[next]))!.rows[0].n,0);
    });
    await t.test('concurrent inheritance serializes on the same tasks and writes only one linkage and audit',async()=>{
      const next=await task();const results=await Promise.all([0,1,2].map(()=>withTransaction(c=>inheritFissionSpendRecovery(c,scope(next)))));
      assert.deepEqual(results,[budget,budget,budget]);
      assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE resource_id=$1 AND action='fission.spend.recovery-link'",[next]))!.rows[0].n,1);
    });
  }finally{await dispose();}
});
