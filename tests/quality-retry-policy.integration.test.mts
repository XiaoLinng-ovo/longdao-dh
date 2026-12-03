import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { sweepTimedOutGenerationTasks } from '../apps/server/src/modules/generation-timeout.ts';
import { createGenerationTaskInTransaction, type GenerationUser } from '../apps/server/src/modules/generation-task-create.ts';

test('new original video and storyboard tasks persist maxRetries=2 while explicit zero and analysis defaults remain intact',{
  skip:!process.env.DATABASE_URL,timeout:90000,
},async t=>{
  const dispose=await billingTestDatabase(),org=randomUUID(),workspace=randomUUID(),id=randomUUID();
  t.mock.method(globalThis,'fetch',async()=>{throw new Error('No external model calls allowed');});
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Retry test')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Retry test')",[workspace,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Retry test')",[id,id+'@fixture.invalid']);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)',[id]);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')",[id,workspace]);
    const user={id,workspaceId:workspace,role:'platform_admin',canGenerateVideo:true} as GenerationUser;
    for(const type of ['storyboard','product-video','batch-fission'])for(const explicit of [undefined,0]){
      const result=await withTransaction(client=>createGenerationTaskInTransaction(client,user,{
        type,idempotencyKey:randomUUID(),parameters:{renderMode:'ai-original',count:1},...(explicit!==undefined?{maxRetries:explicit}:{}),
      },'retry-test'));
      assert.equal(result.task.maxRetries,explicit??2);
      const saved=(await query('SELECT max_retries,status,retry_count FROM generation_tasks WHERE id=$1',[result.task.id]))!.rows[0];
      assert.equal(saved.max_retries,explicit??2);assert.equal(saved.status,'queued');assert.equal(saved.retry_count,0);
    }
    const analysis=await withTransaction(client=>createGenerationTaskInTransaction(client,user,{
      type:'frame-analysis',idempotencyKey:randomUUID(),parameters:{renderMode:'ai-original'},
    },'retry-test'));
    assert.equal(analysis.task.maxRetries,3);
    const exhausted=(await query("UPDATE generation_tasks SET status='running',started_at=now()-interval '2 hours',retry_count=2 WHERE workspace_id=$1 AND task_type='storyboard' AND max_retries=2 RETURNING id",[workspace]))!.rows[0];
    await sweepTimedOutGenerationTasks(50);
    const stopped=(await query('SELECT status,retry_count FROM generation_tasks WHERE id=$1',[exhausted.id]))!.rows[0];
    assert.equal(stopped.status,'failed','timeout recovery must not expand the two-retry script limit to three');
    assert.equal(stopped.retry_count,2);
  }finally{await dispose();}
});
