import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';

test('worker leaves unsupported contracts queued without invoking providers',{skip:!process.env.DATABASE_URL,timeout:90000},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),user=randomUUID();
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('No provider requests allowed');});
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Routing fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[workspace,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[user,user+'@fixture.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'tenant_admin')",[user,workspace]);
    for(const policy of [{qualityResilienceVersion:99},{qualityResilienceVersion:null},{qualityResilienceVersion:2,outputRecoveryPolicy:{version:99}},{qualityResilienceVersion:2,outputRecoveryPolicy:null}]){
      const taskId=randomUUID(),snapshot={outputQualityPolicy:policy};
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,input_snapshot,created_by) VALUES($1,$2,'product-video','queued',$3,$4::jsonb,$5)",[taskId,workspace,randomUUID(),JSON.stringify(snapshot),user]);
      const result=await processGenerationJob({data:{taskId,workspaceId:workspace,jobType:'product-video'},log:async()=>undefined,updateProgress:async()=>undefined} as never);
      assert.equal(result.action,'skipped');
      const row=(await query('SELECT status,execution_token,input_snapshot FROM generation_tasks WHERE id=$1',[taskId]))!.rows[0];
      assert.equal(row.status,'queued');assert.equal(row.execution_token,null);assert.deepEqual(row.input_snapshot,snapshot);
    }
  }finally{await dispose();}
});
