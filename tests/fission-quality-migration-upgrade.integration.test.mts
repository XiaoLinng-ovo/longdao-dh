import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { referencePipelineSnapshot } from '../apps/server/src/modules/reference-analysis-rollout.ts';
import { publicAssetDeliverySql } from '../apps/server/src/modules/output-delivery-policy.ts';

test('0102 legacy paid checkpoints survive every quality migration and rollout shutdown', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async () => {
  const dispose = await billingTestDatabase({ throughMigration: '0102_account_closure_recovery.sql' });
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Network forbidden during migration rehearsal'); };
  try {
    const user = randomUUID(), scopes = [0, 1].map(() => ({ organization: randomUUID(), workspace: randomUUID(), asset: randomUUID(), task: randomUUID(), shot: randomUUID(), attempt: randomUUID() }));
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Upgrade fixture')", [user, user + '@fixture.invalid']);
    for (const [index, scope] of scopes.entries()) {
      await query("INSERT INTO organizations(id,name) VALUES($1,'Upgrade fixture')", [scope.organization]);
      await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Upgrade fixture')", [scope.workspace, scope.organization]);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [user, scope.workspace]);
      await query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'trial',now()+interval '1 month')", [scope.organization, user]);
      await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status,metadata) VALUES($1,$2,'fixture',$3,'video','video/mp4',100,'ready','{\"fixtureOnly\":true}'::jsonb)", [scope.asset, scope.workspace, 'legacy-' + index]);
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by,provider_request_id,parameters,input_snapshot,output_asset_id) VALUES($1,$2,'product-video',$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)", [scope.task, scope.workspace, index ? 'failed' : 'succeeded', randomUUID(), user, 'fixture-legacy-request-' + index, JSON.stringify({ workflowVersion: 2, fixtureOnly: true }), JSON.stringify({ model: 'legacy-frozen-model', revision: 7, fixtureOnly: true }), index ? null : scope.asset]);
      await query('INSERT INTO generation_versions(workspace_id,task_id,version,parameters,output_asset_ids) VALUES($1,$2,1,$3::jsonb,$4::uuid[])', [scope.workspace, scope.task, JSON.stringify({ fixtureOnly: true, legacy: index }), index ? [] : [scope.asset]]);
      await query("INSERT INTO fission_original_shots(id,workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,asset_id) VALUES($1,$2,$3,1,1,'legacy-frozen-plan',$4,$5)", [scope.shot, scope.workspace, scope.task, 'fixture-already-submitted-' + index, index ? null : scope.asset]);
      await query("INSERT INTO original_shot_attempts(id,shot_id,attempt_number,status,provider_job_id,asset_id,request_snapshot) VALUES($1,$2,1,$3,$4,$5,'{\"fixtureOnly\":true,\"seconds\":5}'::jsonb)", [scope.attempt, scope.shot, index ? 'unknown' : 'stored', 'fixture-already-submitted-' + index, index ? null : scope.asset]);
      await query('UPDATE fission_original_shots SET current_attempt_id=$2 WHERE id=$1', [scope.shot, scope.attempt]);
      await query("INSERT INTO enterprise_speech_jobs(organization_id,workspace_id,operation,units,status) VALUES($1,$2,'asr',5,'succeeded')", [scope.organization, scope.workspace]);
      await query("INSERT INTO billing_ledger(organization_id,workspace_id,actor_id,task_id,entry_type,consumed_delta,reference_key,note) VALUES($1,$2,$3,$4,'settle',3,$5,'Synthetic historical settlement; no actual charge')", [scope.organization, scope.workspace, user, scope.task, randomUUID()]);
    }
    const snapshot = async () => {
      const tables = ['generation_tasks', 'generation_versions', 'assets', 'fission_original_shots', 'original_shot_attempts', 'billing_accounts', 'billing_ledger', 'memberships', 'enterprise_speech_jobs'];
      const result: Record<string, unknown> = {};
      for (const table of tables) {
        const expression = table === 'enterprise_speech_jobs' ? "to_jsonb(row)-'request_key'" : table==='original_shot_attempts'?"to_jsonb(row)-'spend_origin_attempt_id'":'to_jsonb(row)';
        result[table] = (await query('SELECT COALESCE(jsonb_agg(' + expression + " ORDER BY to_jsonb(row)::text),'[]'::jsonb) AS rows FROM " + table + ' row'))!.rows[0].rows;
      }
      return result;
    };
    const before = await snapshot(), directory = new URL('../apps/server/migrations/postgres/', import.meta.url);
    const migrations = (await readdir(directory)).filter(file => file.endsWith('.sql') && file > '0102_account_closure_recovery.sql').sort();
    assert.ok(migrations.includes('0118_reference_model_requests.sql'));
    assert.ok(migrations.includes('0121_original_video_quote_observations.sql'));
    assert.ok(migrations.includes('0122_fission_spend_commitments.sql'));
    assert.ok(migrations.includes('0123_output_review_usage.sql'));
    assert.ok(migrations.includes('0124_reference_video_semantics.sql'));
    assert.ok(migrations.includes('0125_fission_chat_spend_dispatch.sql'));
    assert.ok(migrations.includes('0126_fission_video_spend_dispatch.sql'));
    // A failed transactional DDL upgrade must leave the legacy schema and checkpoints intact.
    await assert.rejects(withTransaction(async client => {
      await client.query(await readFile(new URL(migrations[0], directory), 'utf8'));
      throw new Error('Injected migration failure before commit');
    }), /Injected migration failure/);
    assert.equal((await query("SELECT to_regclass('commerce.reference_analysis_runs') AS name"))!.rows[0].name, null);
    assert.deepEqual(await snapshot(), before);
    for (const file of migrations) {
      await withTransaction(async client => { await client.query(await readFile(new URL(file, directory), 'utf8')); });
      assert.deepEqual(await snapshot(), before, 'Historical rows changed during ' + file);
    }
    for (const scope of scopes) assert.deepEqual(await referencePipelineSnapshot(scope.workspace, scope.task), {}, 'Upgrade must not enroll old enterprises');
    assert.equal((await query('SELECT count(*)::int AS n FROM original_video_quote_observations'))!.rows[0].n,0,'Historical paid jobs have no invented quotes');
    assert.equal((await query('SELECT count(*)::int AS n FROM reference_video_semantic_settings'))!.rows[0].n,0,'Upgrade never authorizes native media for existing enterprises');
    assert.equal((await query('SELECT count(*)::int AS n FROM fission_chat_spend_authorizations'))!.rows[0].n,0,'Upgrade never declares supplier prices or enrolls paid history');
    assert.equal((await query('SELECT count(*)::int AS n FROM original_shot_attempts WHERE spend_origin_attempt_id IS NOT NULL'))!.rows[0].n,0,'Upgrade never fabricates historical monetary request origins');
    for(const table of ['fission_spend_accounts','fission_spend_budgets','fission_spend_task_links','fission_spend_commitments','fission_spend_events'])
      assert.equal((await query('SELECT count(*)::int AS n FROM '+table))!.rows[0].n,0,'Upgrade must not invent authorization, reservations or settlement: '+table);
    const first = scopes[0], other = scopes[1];
    await query('INSERT INTO reference_analysis_rollouts(workspace_id,enabled,percentage) VALUES($1,true,100)', [first.workspace]);
    const enabled = await referencePipelineSnapshot(first.workspace, randomUUID());
    assert.equal(enabled.analysisPipelineVersion, 3);
    assert.equal(enabled.referenceNativeVideoVersion,undefined,'Rollout without explicit supplier/media authorization remains frame-only');
    assert.deepEqual(await referencePipelineSnapshot(other.workspace, randomUUID()), {});
    await query('UPDATE reference_analysis_rollouts SET enabled=false,revision=revision+1 WHERE workspace_id=$1', [first.workspace]);
    assert.deepEqual(await referencePipelineSnapshot(first.workspace, randomUUID()), {});
    assert.equal(enabled.referenceModelJournalVersion, 1, 'Stopping enrollment must not rewrite a frozen new-policy snapshot');
    assert.deepEqual(await snapshot(), before);
    assert.equal((await query('SELECT id FROM assets a WHERE a.id=$1 AND ' + publicAssetDeliverySql('a'), [first.asset]))!.rowCount, 1, 'Historical delivered media remains readable');
    await assert.rejects(query("INSERT INTO native_speech_recovery_runs(workspace_id,task_id,asset_id,binding) VALUES($1,$2,$3,$4)", [other.workspace, first.task, first.asset, 'a'.repeat(64)]), error => (error as { code?: string }).code === '23503');
    assert.equal((await query('SELECT count(*)::int AS n FROM native_speech_recovery_runs'))!.rows[0].n, 0);
  } finally { globalThis.fetch = fetch; await dispose(); }
});

test('0123 through 0130 preserve paid reviews, shot attempts and existing cash declarations',{skip:!process.env.DATABASE_URL,timeout:120000},async()=>{
  const dispose=await billingTestDatabase({throughMigration:'0122_fission_spend_commitments.sql'});
  try {
    const org=randomUUID(),workspace=randomUUID(),task=randomUUID(),asset=randomUUID(),candidate=randomUUID(),review=randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Review usage upgrade fixture')",[org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')",[workspace,org]);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key) VALUES($1,$2,'product-video','failed',$3)",[task,workspace,randomUUID()]);
    await query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','prior.mp4','video','video/mp4',100,'ready')",[asset,workspace]);
    await query("INSERT INTO generation_output_candidates(id,workspace_id,task_id,variant_index,asset_id,binding,media_sha256,media) VALUES($1,$2,$3,1,$4,'frozen-review',$5,'{}'::jsonb)",[candidate,workspace,task,asset,'a'.repeat(64)]);
    await query("INSERT INTO generation_output_reviews(id,workspace_id,candidate_id,group_index,binding,status,owner_token,result,provider_request_id,cost_amount,cost_currency) VALUES($1,$2,$3,0,'frozen-review','unknown-execution',$4,'{\"legacy\":true}'::jsonb,'prior-paid-review',0.03,'USD')",[review,workspace,candidate,randomUUID()]);
    const before=(await query('SELECT to_jsonb(r) AS value FROM generation_output_reviews r WHERE id=$1',[review]))!.rows[0].value;
    const sql=await readFile(new URL('../apps/server/migrations/postgres/0123_output_review_usage.sql',import.meta.url),'utf8');
    await assert.rejects(withTransaction(async c=>{await c.query(sql);throw new Error('rollback usage migration');}),/rollback usage migration/);
    assert.equal((await query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='commerce' AND table_name='generation_output_reviews' AND column_name='provider_usage'"))!.rows[0].n,0);
    await withTransaction(c=>c.query(sql));
    const after=(await query("SELECT to_jsonb(r)-'provider_usage' AS value,provider_usage FROM generation_output_reviews r WHERE id=$1",[review]))!.rows[0];
    assert.deepEqual(after.value,before);assert.equal(after.provider_usage,null);
    await query("UPDATE generation_output_reviews SET error_code='PRIOR_STATUS_STILL_UNKNOWN' WHERE id=$1",[review]);
    assert.equal((await query('SELECT provider_usage FROM generation_output_reviews WHERE id=$1',[review]))!.rows[0].provider_usage,null);
    const beforeVideo=(await query('SELECT to_jsonb(r) AS value FROM generation_output_reviews r WHERE id=$1',[review]))!.rows[0].value;
    const videoSql=await readFile(new URL('../apps/server/migrations/postgres/0124_reference_video_semantics.sql',import.meta.url),'utf8');
    await assert.rejects(withTransaction(async c=>{await c.query(videoSql);throw new Error('rollback video authorization migration');}),/rollback video authorization migration/);
    assert.equal((await query("SELECT to_regclass('commerce.reference_video_semantic_settings') AS name"))!.rows[0].name,null);
    await withTransaction(c=>c.query(videoSql));
    assert.deepEqual((await query('SELECT to_jsonb(r) AS value FROM generation_output_reviews r WHERE id=$1',[review]))!.rows[0].value,beforeVideo);
    assert.equal((await query('SELECT count(*)::int AS n FROM reference_video_semantic_settings'))!.rows[0].n,0);
    const spendSql=await readFile(new URL('../apps/server/migrations/postgres/0125_fission_chat_spend_dispatch.sql',import.meta.url),'utf8');
    await assert.rejects(withTransaction(async c=>{await c.query(spendSql);throw new Error('rollback chat spend migration');}),/rollback chat spend migration/);
    assert.equal((await query("SELECT to_regclass('commerce.fission_chat_spend_authorizations') AS name"))!.rows[0].name,null);
    await withTransaction(c=>c.query(spendSql));
    assert.deepEqual((await query('SELECT to_jsonb(r) AS value FROM generation_output_reviews r WHERE id=$1',[review]))!.rows[0].value,beforeVideo);
    assert.equal((await query('SELECT count(*)::int AS n FROM fission_chat_spend_authorizations'))!.rows[0].n,0);
    const actor=randomUUID(),source=randomUUID(),account=randomUUID(),budget=randomUUID(),authorization=randomUUID(),shot=randomUUID(),attempt=randomUUID();
    await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Migration fixture')",[actor,actor+'@fixture.invalid']);
    await query("INSERT INTO enterprise_ai_configs(id,organization_id,name,model,secret) VALUES($1,$2,'Fixture','fixture','{}'::jsonb)",[source,org]);
    await query("INSERT INTO fission_spend_accounts(id,organization_id,currency,limit_amount,valid_until,authorization_ref_sha256) VALUES($1,$2,'USD',1,now()+interval '1 hour',$3)",[account,org,'a'.repeat(64)]);
    await query('INSERT INTO fission_spend_budgets(id,workspace_id,account_id,root_task_id,limit_amount,authorization_ref_sha256) VALUES($1,$2,$3,$4,1,$5)',[budget,workspace,account,task,'a'.repeat(64)]);
    await query("INSERT INTO fission_chat_spend_authorizations(id,budget_id,workspace_id,stage,capability,source_config_id,source_revision,binding_revision,enterprise_revision,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by) VALUES($1,$2,$3,'script','storyboard',$4,1,1,1,0.2,$5,$6,now()+interval '1 hour',$7)",[authorization,budget,workspace,source,'b'.repeat(64),'c'.repeat(64),actor]);
    await query("INSERT INTO fission_original_shots(id,workspace_id,task_id,variant_index,shot_index,plan_hash) VALUES($1,$2,$3,1,1,'frozen')",[shot,workspace,task]);
    await query("INSERT INTO original_shot_attempts(id,shot_id,attempt_number,status,request_snapshot) VALUES($1,$2,1,'unknown','{\"frozen\":true}'::jsonb)",[attempt,shot]);
    await query('UPDATE fission_original_shots SET current_attempt_id=$2 WHERE id=$1',[shot,attempt]);
    const beforeAuthorization=(await query('SELECT to_jsonb(a) AS value FROM fission_chat_spend_authorizations a WHERE id=$1',[authorization]))!.rows[0].value;
    const beforeAttempt=(await query('SELECT to_jsonb(a) AS value FROM original_shot_attempts a WHERE id=$1',[attempt]))!.rows[0].value;
    const videoSpendSql=await readFile(new URL('../apps/server/migrations/postgres/0126_fission_video_spend_dispatch.sql',import.meta.url),'utf8');
    await assert.rejects(withTransaction(async c=>{await c.query(videoSpendSql);throw new Error('rollback video spend migration');}),/rollback video spend migration/);
    assert.equal((await query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='commerce' AND table_name='original_shot_attempts' AND column_name='spend_origin_attempt_id'"))!.rows[0].n,0);
    await withTransaction(c=>c.query(videoSpendSql));
    const afterAuthorization=(await query("SELECT to_jsonb(a)-'video_max_clip_seconds'-'video_quote_no_charge_sha256' AS value,video_max_clip_seconds,video_quote_no_charge_sha256 FROM fission_chat_spend_authorizations a WHERE id=$1",[authorization]))!.rows[0];
    assert.deepEqual(afterAuthorization.value,beforeAuthorization);assert.equal(afterAuthorization.video_max_clip_seconds,null);assert.equal(afterAuthorization.video_quote_no_charge_sha256,null);
    const afterAttempt=(await query("SELECT to_jsonb(a)-'spend_origin_attempt_id' AS value,spend_origin_attempt_id FROM original_shot_attempts a WHERE id=$1",[attempt]))!.rows[0];
    assert.deepEqual(afterAttempt.value,beforeAttempt);assert.equal(afterAttempt.spend_origin_attempt_id,null);
    assert.deepEqual((await query('SELECT to_jsonb(r) AS value FROM generation_output_reviews r WHERE id=$1',[review]))!.rows[0].value,beforeVideo);
    const preservedAuthorization=(await query('SELECT to_jsonb(a) AS value FROM fission_chat_spend_authorizations a WHERE id=$1',[authorization]))!.rows[0].value;
    const preservedAttempt=(await query('SELECT to_jsonb(a) AS value FROM original_shot_attempts a WHERE id=$1',[attempt]))!.rows[0].value;
    const speechSpendSql=await readFile(new URL('../apps/server/migrations/postgres/0127_fission_speech_spend_dispatch.sql',import.meta.url),'utf8');
    await assert.rejects(withTransaction(async c=>{await c.query(speechSpendSql);throw new Error('rollback speech spend migration');}),/rollback speech spend migration/);
    assert.equal((await query("SELECT to_regclass('commerce.fission_speech_spend_authorizations') AS name"))!.rows[0].name,null);
    await withTransaction(c=>c.query(speechSpendSql));
    assert.equal((await query('SELECT count(*)::int AS n FROM fission_speech_spend_authorizations'))!.rows[0].n,0);
    assert.deepEqual((await query('SELECT to_jsonb(a) AS value FROM fission_chat_spend_authorizations a WHERE id=$1',[authorization]))!.rows[0].value,preservedAuthorization);
    assert.deepEqual((await query('SELECT to_jsonb(a) AS value FROM original_shot_attempts a WHERE id=$1',[attempt]))!.rows[0].value,preservedAttempt);
    assert.deepEqual((await query('SELECT to_jsonb(r) AS value FROM generation_output_reviews r WHERE id=$1',[review]))!.rows[0].value,beforeVideo);
    const speechAuthorization=randomUUID();
    await query("INSERT INTO fission_speech_spend_authorizations(id,budget_id,workspace_id,stage,request_model,source_binding_sha256,max_request_units,max_request_amount,cost_basis_sha256,supplier_account_sha256,valid_until,authorized_by) VALUES($1,$2,$3,'reference-asr','historical-asr',$4,600,0.2,$4,$4,now()+interval '1 hour',$5)",[speechAuthorization,budget,workspace,'d'.repeat(64),actor]);
    const beforeSpeechAuthorization=(await query('SELECT to_jsonb(a) AS value FROM fission_speech_spend_authorizations a WHERE id=$1',[speechAuthorization]))!.rows[0].value;
    const ttsSpendSql=await readFile(new URL('../apps/server/migrations/postgres/0128_fission_tts_spend_dispatch.sql',import.meta.url),'utf8');
    await assert.rejects(withTransaction(async c=>{await c.query(ttsSpendSql);throw new Error('rollback tts spend migration');}),/rollback tts spend migration/);
    const constraint=async()=>(await query("SELECT pg_get_constraintdef(oid) AS value FROM pg_constraint WHERE conrelid='commerce.fission_speech_spend_authorizations'::regclass AND conname='fission_speech_spend_authorizations_stage_check'"))!.rows[0].value;
    assert.doesNotMatch(await constraint(),/'speech'/);
    await withTransaction(c=>c.query(ttsSpendSql));assert.match(await constraint(),/'speech'/);
    assert.deepEqual((await query('SELECT to_jsonb(a) AS value FROM fission_speech_spend_authorizations a WHERE id=$1',[speechAuthorization]))!.rows[0].value,beforeSpeechAuthorization);
    assert.equal((await query("SELECT count(*)::int AS n FROM fission_speech_spend_authorizations WHERE stage='speech'"))!.rows[0].n,0);
    const lookupSpendSql=await readFile(new URL('../apps/server/migrations/postgres/0129_fission_lookup_spend_dispatch.sql',import.meta.url),'utf8');
    await assert.rejects(withTransaction(async c=>{await c.query(lookupSpendSql);throw new Error('rollback lookup spend migration');}),/rollback lookup spend migration/);
    assert.equal((await query("SELECT to_regclass('commerce.fission_lookup_spend_authorizations') AS name"))!.rows[0].name,null);
    const spendStages=async()=>(await query("SELECT pg_get_constraintdef(oid) AS value FROM pg_constraint WHERE conrelid='commerce.fission_spend_commitments'::regclass AND conname='fission_spend_commitments_stage_check'"))!.rows[0].value;
    assert.doesNotMatch(await spendStages(),/'reference-lookup'/);
    await withTransaction(c=>c.query(lookupSpendSql));assert.match(await spendStages(),/'reference-lookup'/);
    assert.equal((await query('SELECT count(*)::int AS n FROM fission_lookup_spend_authorizations'))!.rows[0].n,0);
    assert.deepEqual((await query('SELECT to_jsonb(a) AS value FROM fission_speech_spend_authorizations a WHERE id=$1',[speechAuthorization]))!.rows[0].value,beforeSpeechAuthorization);
    assert.deepEqual((await query('SELECT to_jsonb(a) AS value FROM fission_chat_spend_authorizations a WHERE id=$1',[authorization]))!.rows[0].value,preservedAuthorization);
    assert.deepEqual((await query('SELECT to_jsonb(a) AS value FROM original_shot_attempts a WHERE id=$1',[attempt]))!.rows[0].value,preservedAttempt);
    assert.deepEqual((await query('SELECT to_jsonb(r) AS value FROM generation_output_reviews r WHERE id=$1',[review]))!.rows[0].value,beforeVideo);
    const oldLookup=randomUUID();
    await query('INSERT INTO reference_review_runs(task_id,workspace_id,binding) VALUES($1,$2,$3)',[task,workspace,'e'.repeat(64)]);
    await query("INSERT INTO reference_review_requests(id,workspace_id,task_id,phase,stage,input_binding,status,owner_token,result,provider_request_id,cost_amount,cost_currency) VALUES($1,$2,$3,'initial','lookup',$4,'unknown-execution',$5,'{\"historicalPaid\":true}'::jsonb,'prior-paid-lookup',0.2,'USD')",[oldLookup,workspace,task,'e'.repeat(64),randomUUID()]);
    const lookupBefore=(await query('SELECT to_jsonb(r) AS value FROM reference_review_requests r WHERE id=$1',[oldLookup]))!.rows[0].value;
    const lookupRecoverySql=await readFile(new URL('../apps/server/migrations/postgres/0130_reference_lookup_not_dispatched_recovery.sql',import.meta.url),'utf8');
    await assert.rejects(withTransaction(async c=>{await c.query(lookupRecoverySql);throw new Error('rollback lookup recovery migration');}),/rollback lookup recovery migration/);
    assert.equal((await query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='commerce' AND table_name='reference_review_requests' AND column_name='lookup_dispatch_state'"))!.rows[0].n,0);
    await withTransaction(c=>c.query(lookupRecoverySql));
    const lookupAfter=(await query("SELECT to_jsonb(r)-'lookup_dispatch_state'-'lookup_payload_sha256'-'lookup_recovery_count' AS value,lookup_dispatch_state,lookup_payload_sha256,lookup_recovery_count FROM reference_review_requests r WHERE id=$1",[oldLookup]))!.rows[0];
    assert.deepEqual(lookupAfter.value,lookupBefore);assert.equal(lookupAfter.lookup_dispatch_state,null);assert.equal(lookupAfter.lookup_payload_sha256,null);assert.equal(lookupAfter.lookup_recovery_count,0);
    await assert.rejects(query("UPDATE reference_review_requests SET lookup_dispatch_state='not-dispatched' WHERE id=$1",[oldLookup]),/REFERENCE_LOOKUP_LEGACY_DISPATCH_IMMUTABLE/);
  } finally {await dispose();}
});
