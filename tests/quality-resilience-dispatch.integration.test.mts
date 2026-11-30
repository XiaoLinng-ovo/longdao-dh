import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';
import { qualityDispatchLock } from '../apps/server/src/infrastructure/quality-resilience-dispatch.ts';
import { authorizeFissionSpendAccount, authorizeFissionTaskBudget, reserveFissionSpend, startFissionSpendDispatch, markFissionSpendUnknown } from '../apps/server/src/modules/fission-spend-commitments.ts';

test('0132 upgrade is additive and dispatch pause orders against the durable money boundary', { skip: !process.env.DATABASE_URL, timeout: 90000 }, async () => {
  const dispose = await billingTestDatabase({ throughMigration: '0131_quality_resilience_rollout.sql' });
  const org = randomUUID(), workspace = randomUUID(), admin = randomUUID(), taskId = randomUUID(), token = randomUUID(), hash = 'a'.repeat(64);
  const snapshot = { outputQualityPolicy: { qualityResilienceVersion: 2, maxReviewCalls: 15, maxAutomaticVideoRegenerations: 0 } };
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Pause fixture')", [org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')", [workspace,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')", [admin,admin+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')", [admin,workspace]);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,input_snapshot,execution_token,created_by) VALUES($1,$2,'product-video','running',$3,$4::jsonb,$5,$6)", [taskId,workspace,randomUUID(),JSON.stringify(snapshot),token,admin]);
    const sql = await readFile(new URL('../apps/server/migrations/postgres/0132_quality_resilience_dispatch_pause.sql',import.meta.url),'utf8');
    await assert.rejects(() => withTransaction(async c => { await c.query(sql); throw new Error('DDL interruption'); }));
    assert.equal((await query("SELECT to_regclass('commerce.quality_resilience_dispatch_controls') AS name"))!.rows[0].name,null);
    await withTransaction(c => c.query(sql));
    const account = await authorizeFissionSpendAccount({ workspaceId:workspace,actorId:admin,currency:'USD',limit:'1',validUntil:new Date(Date.now()+3600000).toISOString(),expectedRevision:0,evidenceSha256:hash,enabled:true });
    await authorizeFissionTaskBudget({workspaceId:workspace,taskId,actorId:admin,accountId:account.id,limit:'1',evidenceSha256:hash});
    const scope={workspaceId:workspace,taskId};
    const held=await withGenerationExecution(token,()=>reserveFissionSpend({...scope,requestKey:randomUUID(),stage:'output-review',binding:hash,amount:'0.2',currency:'USD',costBasisSha256:hash,supplierAccountSha256:hash}));
    await query('INSERT INTO quality_resilience_dispatch_controls(workspace_id,paused,updated_by) VALUES($1,true,$2)',[workspace,admin]);
    await assert.rejects(()=>withGenerationExecution(token,()=>startFissionSpendDispatch({...scope,id:held.id})),{code:'QUALITY_RESILIENCE_DISPATCH_PAUSED'});
    assert.equal((await query('SELECT status FROM fission_spend_commitments WHERE id=$1',[held.id]))!.rows[0].status,'held');
    await query('UPDATE quality_resilience_dispatch_controls SET paused=false WHERE workspace_id=$1',[workspace]);
    let entered!:()=>void, release!:()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve;}), gate=new Promise<void>(resolve=>{release=resolve;});
    const dispatch=withGenerationExecution(token,()=>withTransaction(async c=>{
      await startFissionSpendDispatch({...scope,id:held.id},c);
      entered();await gate;
    }));
    await ready;
    const pause=withTransaction(async c=>{
      // The administrator cannot commit pause ahead of a dispatch already crossing its durable boundary.
      const acquired=(await c.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',[qualityDispatchLock(workspace)])).rows[0].acquired;
      try{assert.equal(acquired,false);}finally{release();}
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[qualityDispatchLock(workspace)]);
      await c.query('UPDATE quality_resilience_dispatch_controls SET paused=true,revision=revision+1 WHERE workspace_id=$1',[workspace]);
    });
    try{await dispatch;await pause;}finally{release();}
    assert.equal((await query('SELECT status FROM fission_spend_commitments WHERE id=$1',[held.id]))!.rows[0].status,'dispatching');
    await markFissionSpendUnknown({...scope,id:held.id});
    const receipt=(await query('SELECT status,reserved_amount FROM fission_spend_commitments WHERE id=$1',[held.id]))!.rows[0];
    assert.equal(receipt.status,'unknown-execution');assert.equal(receipt.reserved_amount,'0.200000000000');
    assert.deepEqual((await query('SELECT input_snapshot FROM generation_tasks WHERE id=$1',[taskId]))!.rows[0].input_snapshot,snapshot);
  } finally { await dispose(); }
});
