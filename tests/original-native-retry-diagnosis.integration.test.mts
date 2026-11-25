import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { nativeAudioDirection, ORIGINAL_EXECUTION_POLICY } from '../apps/server/src/infrastructure/original-execution.ts';
import { originalShotIdentity, videoExecutionFingerprint } from '../apps/server/src/modules/original-shot-service.ts';
import { preflightOriginalShots } from '../apps/server/src/modules/original-shot-recovery.ts';

test('regression: cross-task retry preserves continuation and pinned enterprise configuration', {
  skip: !process.env.DATABASE_URL, timeout: 60000,
}, async t => {
  const dispose = await billingTestDatabase();
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No live provider requests permitted'); });
  try {
    const organization = randomUUID(), workspace = randomUUID(), owner = randomUUID(), configId = randomUUID();
    const source = randomUUID(), destination = randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Retry diagnosis')", [organization]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Retry diagnosis')", [workspace, organization]);
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Retry diagnosis')", [owner, owner + '@test.invalid']);
    await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Pinned fixture','seedance-2.0','{}'::jsonb)", [configId, organization]);
    for (const id of [source, destination]) await query(
      "INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,created_by) VALUES($1::uuid,$2,'product-video','failed',$4,'{}'::jsonb,$3)",
      [id, workspace, owner, id]);
    const config = { configId: 'fixture-video', baseUrl: 'https://video.invalid', apiKey: 'offline-fixture',
      model: 'seedance-2.0', size: '720x1280' as const, durationSeconds: 8, transitionMode: 'tail-reference' as const,
      audioMode: 'model-native' as const, executionPolicy: ORIGINAL_EXECUTION_POLICY };
    const brief = { name: 'Shirt', facts: ['Cotton'], appearance: 'White shirt', prohibitedClaims: '', imageAssetIds: [] };
    const shot = { index: 1, durationSeconds: 8, visual: 'White shirt', videoPrompt: 'White shirt',
      voiceover: 'Cotton shirt', sellingPoint: 'Cotton', factIds: [1] };
    const plan = { title: 'Shirt', creativeConcept: 'Product', adaptationNotes: '', publishCopy: 'Cotton', shots: [shot] };
    const binding = { version: 'tail-reference-v1' as const, mode: 'tail-reference' as const, predecessor: null };
    const direction = nativeAudioDirection(plan);
    const identity = originalShotIdentity({ shot, brief, config: { ...config, nativeAudio: direction }, continuation: binding });
    await query(`INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,
      provider_config_fingerprint,continuation_binding,enterprise_config_id,enterprise_config_revision)
      VALUES($1,$2,1,1,$3,'paid-existing',$4,$5::jsonb,$6,1)`,
      [workspace, source, identity.hash, videoExecutionFingerprint(config), JSON.stringify(binding), configId]);
    const route = await readFile(new URL('../apps/server/src/modules/fission-batches.ts', import.meta.url), 'utf8');
    const copySql = route.match(/`(INSERT INTO fission_original_shots\(workspace_id,task_id,[^`]+SELECT workspace_id,\$1,[^`]+WHERE task_id=\$2)`/s)?.[1];
    assert.ok(copySql, 'Exercise the exact current route SQL, not a recreated copy');
    await query(copySql, [destination, source]);
    const copied = (await query(`SELECT provider_job_id,continuation_binding,enterprise_config_id,enterprise_config_revision
      FROM fission_original_shots WHERE task_id=$1`, [destination]))!.rows[0];
    assert.equal(copied.provider_job_id, 'paid-existing');
    assert.deepEqual(copied.continuation_binding, binding);
    assert.equal(copied.enterprise_config_id, configId);
    assert.equal(copied.enterprise_config_revision, 1);
    const recovery=await preflightOriginalShots({ workspaceId: workspace, taskId: destination, plans: [plan],
      brief, config, nativeDirections: [direction] });
    assert.equal(recovery.resumableShots,1);
  } finally { await dispose(); }
});
