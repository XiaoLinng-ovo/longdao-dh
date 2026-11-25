import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { saveGenerationProgress, saveGenerationStage } from '../apps/server/src/workers/generation-progress.ts';
import { generationTaskFields } from '../apps/server/src/modules/generation-task-create.ts';

test('measured progress survives database/API projection without replacing transcript checkpoints', {skip:!process.env.DATABASE_URL}, async()=>{
  const dispose=await billingTestDatabase();
  const org=randomUUID(),workspace=randomUUID(),task=randomUUID(),user=randomUUID();
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)',[org,'Progress fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)',[workspace,org,'Progress fixture']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)',[user,user+'@fixture.invalid','Progress creator']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')",[user,workspace]);
    await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'all_features',now()+interval '30 days')",[org,user]);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,provider_result) VALUES($1,$2,'frame-analysis','running',$3,$4::jsonb)",
      [task,workspace,randomUUID(),JSON.stringify({outputReferences:{preserved:true},metadata:{transcriptCheckpoint:{preserved:true}}})]);
    await query('UPDATE generation_tasks SET created_by=$2 WHERE id=$1',[task,user]);
    await saveGenerationProgress(task,workspace,{kind:'units',stage:'镜头生成',completed:1,total:4,unit:'个',currentPercent:60});
    let row=(await query('SELECT '+generationTaskFields+' FROM generation_tasks WHERE id=$1',[task]))!.rows[0];
    assert.equal(row.progress,40);
    assert.deepEqual(row.progressInfo,{kind:'units',stage:'镜头生成',completed:1,total:4,unit:'个',currentPercent:60});
    assert.deepEqual(row.providerResult.metadata.transcriptCheckpoint,{preserved:true});
    assert.deepEqual(row.providerResult.outputReferences,{preserved:true});
    await saveGenerationStage(task,workspace,'保存生成结果');
    row=(await query('SELECT '+generationTaskFields+' FROM generation_tasks WHERE id=$1',[task]))!.rows[0];
    assert.equal(row.progress,40);
    assert.deepEqual(row.progressInfo,{kind:'units',stage:'保存生成结果',completed:1,total:4,unit:'个',currentPercent:60});
    assert.deepEqual(row.providerResult.metadata.transcriptCheckpoint,{preserved:true});
    await saveGenerationProgress(task,workspace,{kind:'indeterminate',stage:'保存生成结果'});
    row=(await query('SELECT '+generationTaskFields+' FROM generation_tasks WHERE id=$1',[task]))!.rows[0];
    assert.equal(row.progress,0);
    assert.equal(row.progressInfo.kind,'indeterminate');
    await assert.rejects(()=>saveGenerationProgress(task,randomUUID(),{kind:'indeterminate',stage:'wrong workspace'}));
    await query("UPDATE generation_tasks SET status='cancelled' WHERE id=$1",[task]);
    await assert.rejects(()=>saveGenerationProgress(task,workspace,{kind:'units',stage:'镜头',completed:4,total:4,unit:'个'}));
    row=(await query('SELECT '+generationTaskFields+' FROM generation_tasks WHERE id=$1',[task]))!.rows[0];
    assert.equal(row.status,'cancelled');
    assert.equal(row.progressInfo.stage,'保存生成结果');
  } finally { await dispose(); }
});

