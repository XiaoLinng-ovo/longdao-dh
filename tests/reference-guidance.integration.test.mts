import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { dispatchFissionBatches } from '../apps/server/src/modules/fission-batches.ts';
import { loadFissionReference } from '../apps/server/src/modules/fission-reference.ts';
import { billingTestDatabase } from './billing-test-database.mts';

test('failed optional reference dispatches storyboard, but billing, access, explicit rejection and cancellation do not', {
  skip: !process.env.DATABASE_URL, timeout: 90000,
}, async () => {
  const dispose = await billingTestDatabase();
  const [org, workspace, other, user, video, asset] = Array.from({ length: 6 }, () => randomUUID());
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Reference fallback fixture')", [org]);
    for (const id of [workspace, other]) await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')", [id, org]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')", [user, user+'@fixture.invalid']);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','source.mp4','video','video/mp4',10,'ready')", [asset, workspace]);
    await query("INSERT INTO video_materials(id,workspace_id,asset_id,title,duration_seconds) VALUES($1,$2,$3,'Fixture',8)", [video, workspace, asset]);
    for (const [code, status, allowed] of [
      ['SHOT_MATCH_INVALID','failed',true], ['AI_PROVIDER_TIMEOUT','failed',true],
      ['REFERENCE_QUALITY_BLOCKED','failed',true], ['REFERENCE_QUALITY_INSUFFICIENT','failed',true],
      ['REFERENCE_REVIEW_EXECUTION_UNKNOWN','failed',false],
      ['INSUFFICIENT_CREDITS','failed',false], ['TASK_ENTERPRISE_ACCESS_REVOKED','failed',false],
      ['AI_PROVIDER_HTTP_ERROR','failed',false], ['TASK_CANCELLED','cancelled',false],
    ] as const) {
      const [batch,item,reference,board] = Array.from({length:4},()=>randomUUID());
      const key = 'reference-'+reference;
      await query("INSERT INTO fission_batches(id,workspace_id,created_by,request_key,selection_key) VALUES($1,$2,$3,$4,$4)", [batch, workspace, user, randomUUID()]);
      await query('INSERT INTO fission_batch_items(id,batch_id,workspace_id,source_video_id,position) VALUES($1,$2,$3,$4,0)', [item,batch,workspace,video]);
      await query(`INSERT INTO generation_tasks(id,workspace_id,video_id,input_asset_id,task_type,status,error_code,idempotency_key,parameters,created_by)
        VALUES($1,$2,$3,$4,'frame-analysis',$5,$6,$7,$8::jsonb,$9)`, [reference,workspace,video,asset,status,code,key,
        JSON.stringify({workflowVersion:2,renderMode:'ai-original',sourceAssetId:asset,sourceVideo:{durationSeconds:8}}),user]);
      await query(`INSERT INTO generation_tasks(id,workspace_id,video_id,task_type,status,idempotency_key,parameters,created_by)
        VALUES($1,$2,$3,'storyboard','queued',$4,$5::jsonb,$6)`, [board,workspace,video,'board-'+board,
        JSON.stringify({workflowVersion:2,renderMode:'ai-original',referenceAnalysisKey:key}),user]);
      for (const [task,stage,dispatched] of [[reference,'transcript',true],[board,'storyboard',false]]) await query(
        'INSERT INTO fission_batch_tasks(task_id,batch_id,item_id,workspace_id,stage,variant,revision,dispatched) VALUES($1,$2,$3,$4,$5,0,1,$6)', [task,batch,item,workspace,stage,dispatched]);
      if (allowed) {
        const guidance = await loadFissionReference(workspace,reference);
        assert.equal((guidance.evidence.referenceAnalysis as any).basis,'product-only');
        assert.equal(guidance.evidence.inputAssetId,asset);
        assert.equal(guidance.evidence.transcript,undefined);
        assert.equal((await loadFissionReference(workspace,reference)).revision,guidance.revision);
        await assert.rejects(loadFissionReference(other,reference), /参考分析未完成/);
      } else await assert.rejects(loadFissionReference(workspace,reference), /参考分析未完成/);
      const dispatched = await dispatchFissionBatches();
      assert.equal(dispatched.includes(board),allowed,code);
      const saved = (await query('SELECT status,error_code FROM generation_tasks WHERE id=$1',[board]))!.rows[0];
      assert.equal(saved.status,allowed?'queued':'cancelled');
      if (allowed) await query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[board]);
      assert.equal((await query('SELECT status FROM generation_tasks WHERE id=$1',[reference]))!.rows[0].status,status,'original failure evidence stays intact');
      if (code === 'SHOT_MATCH_INVALID') {
        await query('UPDATE generation_tasks SET provider_result=$2::jsonb WHERE id=$1', [reference, JSON.stringify({
          metadata: { analysisEvidence: { videoId:video,inputAssetId:asset,analysisBasis:'video-frames',audioAnalyzed:true,durationSeconds:8,frames:[{assetId:asset}],referenceCoverage:{mode:'visual-only',omittedSegments:0} } },
          rawResponse: { choices:[{message:{content:JSON.stringify({scene:'服装展示',shots:[{timeRange:'0.079-1.190秒',visual:'上衣近景'}]})}}] },
        })]);
        const restored = await loadFissionReference(workspace,reference);
        assert.equal((restored.evidence.shotMatches as any[])[0].sourceEndSeconds,1.19);
        assert.equal((restored.evidence.referenceAnalysis as any).basis,'reference');
      }
    }
    assert.equal((await query('SELECT count(*)::int n FROM billing_ledger'))!.rows[0].n,0);
  } finally { await dispose(); }
});
