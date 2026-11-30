import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query,withTransaction } from '../apps/server/src/infrastructure/postgres.ts';

test('0133 and 0134 recover from interrupted DDL without altering historical task snapshots',{skip:!process.env.DATABASE_URL,timeout:90000},async()=>{
  const dispose=await billingTestDatabase({throughMigration:'0132_quality_resilience_dispatch_pause.sql'});
  const org=randomUUID(),workspace=randomUUID(),user=randomUUID(),task=randomUUID();
  const snapshot={outputQualityPolicy:{version:1,maxReviewCalls:15,maxAutomaticVideoRegenerations:0},fixture:'historical'};
  try{
    await query("INSERT INTO organizations(id,name) VALUES($1,'Migration fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[workspace,org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')",[user,user+'@fixture.invalid']);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,input_snapshot,created_by) VALUES($1,$2,'product-video','queued',$3,$4::jsonb,$5)",[task,workspace,randomUUID(),JSON.stringify(snapshot),user]);
    for(const [name,tables] of [['0133_output_evidence_recovery.sql',['output_evidence_recovery_runs','output_evidence_recovery_requests']],['0134_output_local_audio_repair.sql',['output_local_audio_repairs']]] as const){
      const sql=await readFile(new URL('../apps/server/migrations/postgres/'+name,import.meta.url),'utf8');
      await assert.rejects(()=>withTransaction(async c=>{await c.query(sql);throw new Error('Interrupted DDL fixture');}));
      for(const table of tables)assert.equal((await query('SELECT to_regclass($1) AS name',['commerce.'+table]))!.rows[0].name,null);
      await withTransaction(c=>c.query(sql));
      // The runner owns once-only history; raw replay must not silently replace durable recovery rows.
      await assert.rejects(()=>withTransaction(c=>c.query(sql)),{code:'42P07'});
      for(const table of tables)assert.equal((await query('SELECT count(*)::int AS count FROM '+table))!.rows[0].count,0);
      const row=(await query('SELECT status,input_snapshot FROM generation_tasks WHERE id=$1',[task]))!.rows[0];
      assert.equal(row.status,'queued');assert.deepEqual(row.input_snapshot,snapshot);
    }
  }finally{await dispose();}
});
