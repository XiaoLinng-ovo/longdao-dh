import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mkdtemp, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { TaskFailureFiles } from '../apps/server/src/infrastructure/task-failure-files.ts';
import { exportTaskFailures, recordTaskFailure, startTaskFailureLogging } from '../apps/server/src/infrastructure/task-failure-logs.ts';
import { processGenerationJob } from '../apps/server/src/workers/generation.ts';
import { runWithTaskFailureLogging } from '../apps/server/src/workers/task-failure-logging.ts';
import { registerTaskFailureHttpLogging } from '../apps/server/src/infrastructure/task-failure-http.ts';
import { HttpError } from '../apps/server/src/infrastructure/http.ts';

test('failure journal survives retries and exports automatically without paid providers', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const directory = await mkdtemp(join(tmpdir(), 'task-failure-db-'));
  const org = randomUUID(), workspace = randomUUID(), user = randomUUID(), product = randomUUID();
  const task = randomUUID();
  const count = async (id: string) => (await query('SELECT count(*)::int AS n FROM task_failure_logs WHERE task_id=$1', [id]))!.rows[0].n;
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Failure logging fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Failure logging fixture']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [user, user + '@test.invalid', 'Fixture']);
    await query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)', [product, workspace, 'Fixture']);

    await t.test('generation failure preserves upstream diagnosis but excludes prompts, URLs and secrets', async () => {
      await query(`INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,provider_result)
        VALUES($1,$2,'product-video','running',$3,$4::jsonb)`, [task, workspace, randomUUID(), JSON.stringify({
        outputText: 'private-output', metadata: { apiKey: 'private-key', progressInfo: { stage: 'submit' },
          videoAttempt: { stage: 'submit', httpStatus: 502, upstreamRequestId: 'fixture-upstream-id', submissionRejected: false, model: 'seedance-2.0-mini', seconds: 4 } },
      })]);
      await query(`INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id)
        VALUES($1,$2,1,1,'fixture','fixture-paid-job')`, [workspace, task]);
      await query("UPDATE generation_tasks SET status='failed',error_code='VIDEO_PROVIDER_HTTP_ERROR',error_message=$2 WHERE id=$1",
        [task, 'HTTP 502 Bearer private-auth https://host/private?key=private-key prompt=private-prompt']);
      const row = (await query('SELECT * FROM task_failure_logs WHERE task_id=$1', [task]))!.rows[0];
      assert.equal(row.details.upstreamRequestId, 'fixture-upstream-id');
      assert.equal(row.details.submissionRejected, false); assert.equal(row.details.httpStatus, 502);
      assert.equal(row.details.shots[0].providerJobId, 'fixture-paid-job');
      assert.ok(!JSON.stringify(row).includes('private-'));
      await query('UPDATE generation_tasks SET updated_at=now() WHERE id=$1', [task]);
      assert.equal(await count(task), 1, 'heartbeats and unrelated edits do not duplicate failures');
      await query("UPDATE generation_tasks SET status='queued',error_code=NULL,error_message=NULL WHERE id=$1", [task]);
      assert.equal(await count(task), 1, 'retry must not clear the previous journal entry');
      await query("UPDATE generation_tasks SET status='failed',error_code='SECOND_FAILURE',error_message='Second failure' WHERE id=$1", [task]);
      assert.equal(await count(task), 2);
      await query('DELETE FROM generation_tasks WHERE id=$1', [task]);
      assert.equal(await count(task), 2, 'task deletion must not cascade into the journal');
    });

    await t.test('automatic timeout requeue is recorded and rolled-back failures are not', async () => {
      const id = randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key) VALUES($1,$2,'frame-analysis','running',$3)", [id, workspace, randomUUID()]);
      await query("UPDATE generation_tasks SET status='queued',retry_count=retry_count+1,last_timeout_at=now(),error_message='timeout retry' WHERE id=$1", [id]);
      const row = (await query('SELECT * FROM task_failure_logs WHERE task_id=$1', [id]))!.rows[0];
      assert.equal(row.error_code, 'GENERATION_TIMEOUT'); assert.equal(row.details.automaticRetry, true);
      await assert.rejects(withTransaction(async client => {
        await client.query("UPDATE generation_tasks SET status='failed',error_code='ROLLBACK' WHERE id=$1", [id]);
        throw new Error('fixture rollback');
      }));
      assert.equal(await count(id), 1);
    });

    await t.test('download, partial collection, workflow, outbox and campaign failures are captured', async () => {
      const batch = randomUUID(), download = randomUUID(), run = randomUUID(), workflow = randomUUID(), step = randomUUID(), event = randomUUID(), campaign = randomUUID();
      await query('INSERT INTO video_download_batches(id,workspace_id,created_by,request_key,selection) VALUES($1,$2,$3,$4,\'{}\')', [batch, workspace, user, randomUUID()]);
      await query(`INSERT INTO video_download_jobs(id,batch_id,workspace_id,ordinal,source_id,source_url,source_metadata,product_id,mode,status,error_message)
        VALUES($1,$2,$3,1,'fixture','https://fixture.invalid/private','{}',$4,'direct','failed','download interrupted')`, [download, batch, workspace, product]);
      await query("INSERT INTO buyin_collection_runs(id,workspace_id,trigger_source,status,error_message) VALUES($1,$2,'manual','partial','partial import')", [run, workspace]);
      await query("INSERT INTO workflows(id,workspace_id,type,created_by,status) VALUES($1,$2,'fixture',$3,'running')", [workflow, workspace, user]);
      await query("INSERT INTO workflow_steps(id,workflow_id,step_order,step_type,status,error_code,error_message) VALUES($1,$2,0,'fixture','failed','STEP_FAILURE','Step failed')", [step, workflow]);
      await query("UPDATE workflows SET status='failed' WHERE id=$1", [workflow]);
      await query("INSERT INTO outbox_events(id,workspace_id,topic,event_type,status,last_error) VALUES($1,$2,'fixture','fixture','dead','delivery failed')", [event, workspace]);
      await query("INSERT INTO campaigns(id,workspace_id,name,sync_status,metadata) VALUES($1,$2,'fixture','failed',$3::jsonb)", [campaign, workspace, JSON.stringify({ sync: { error: 'Campaign failed' } })]);
      for (const id of [download, run, workflow, step, event, campaign]) assert.equal(await count(id), 1, id);
      const row = (await query('SELECT workspace_id FROM task_failure_logs WHERE task_id=$1', [step]))!.rows[0];
      assert.equal(row.workspace_id, workspace);
      assert.equal((await query('SELECT error_message FROM task_failure_logs WHERE task_id=$1', [campaign]))!.rows[0].error_message, 'Campaign failed');
    });

    await t.test('returned worker failures and thrown errors retain the original execution result', async () => {
      const id = randomUUID(), job = { id, data: { workspaceId: workspace } };
      const expected = { action: 'failed', reason: 'sync failed' };
      assert.equal(await runWithTaskFailureLogging('order-sync', job, async () => expected), expected);
      const error = new Error('worker failed');
      await assert.rejects(runWithTaskFailureLogging('material-processing', job, async () => { throw error; }), value => value === error);
      assert.equal(await count(id), 2);
    });

    await t.test('inline generation errors and credential refresh failures are captured', async () => {
      const id = randomUUID(), connection = randomUUID();
      const error = new Error('Inline worker fixture failure');
      await assert.rejects(processGenerationJob({ id, data: {}, log: async () => { throw error; } } as never), value => value === error);
      assert.equal(await count(id), 1);
      await query(`INSERT INTO platform_connections(id,workspace_id,source_platform_id,platform_code,display_name,auth_state,last_error)
        SELECT $1,$2,id,code,'fixture','refresh_failed','refresh fixture failure' FROM source_platforms WHERE code='douyin'`, [connection, workspace]);
      assert.equal(await count(connection), 1);
      assert.equal((await query('SELECT error_message FROM task_failure_logs WHERE task_id=$1', [connection]))!.rows[0].error_message, 'refresh fixture failure');
    });

    await t.test('rejected task commands are journaled without bodies, headers or query strings', async () => {
      const app = Fastify(); registerTaskFailureHttpLogging(app);
      app.addHook('onRequest', async request => { request.requestId = request.id; });
      app.post('/api/v1/fission-batches/:id/commit', async () => { throw new HttpError(409, 'BATCH_PLAN_EMPTY'); });
      app.post('/api/v1/fission-batches/:id/retry', async () => { throw new HttpError(400, 'VIDEO_PROVIDER_REJECTED'); });
      app.post('/api/v1/fission-batches/:id/validate', { schema: { body: { type: 'object', required: ['name'] } } }, async () => ({}));
      try {
        const id = randomUUID();
        const response = await app.inject({ method: 'POST', url: `/api/v1/fission-batches/${id}/commit?secret=private-query`, payload: { prompt: 'private-prompt' } });
        assert.equal(response.statusCode, 409);
        const row = (await query('SELECT * FROM task_failure_logs WHERE task_id=$1', [id]))!.rows[0];
        assert.equal(row.error_code, 'BATCH_PLAN_EMPTY'); assert.equal(row.details.statusCode, 409);
        assert.ok(!JSON.stringify(row).includes('private-'));
        const retryId = randomUUID();
        assert.equal((await app.inject({ method: 'POST', url: `/api/v1/fission-batches/${retryId}/retry` })).statusCode, 400);
        assert.equal(await count(retryId), 1, 'business errors using HTTP 400 must be recorded');
        const invalidId = randomUUID();
        assert.equal((await app.inject({ method: 'POST', url: `/api/v1/fission-batches/${invalidId}/validate`, payload: {} })).statusCode, 400);
        assert.equal(await count(invalidId), 0, 'schema validation must not create task failures');
      } finally { await app.close(); }
    });

    await t.test('failed file exports retain pending rows; recovered and concurrent exporters do not lose failures', async () => {
      const blocked = join(directory, 'blocked'); await writeFile(blocked, 'not a directory');
      const blockedFiles = new TaskFailureFiles({ directory: blocked, maxFileBytes: 50000, maxTotalBytes: 500000, retentionDays: 30 });
      await assert.rejects(exportTaskFailures(blockedFiles));
      assert.equal((await query('SELECT count(*)::int AS n FROM task_failure_logs WHERE exported_at IS NOT NULL'))!.rows[0].n, 0);
      const files = new TaskFailureFiles({ directory: join(directory, 'recovered'), maxFileBytes: 50000, maxTotalBytes: 500000, retentionDays: 30 });
      const total = (await query('SELECT count(*)::int AS n FROM task_failure_logs'))!.rows[0].n;
      const counts = await Promise.all([exportTaskFailures(files), exportTaskFailures(files)]);
      assert.equal(counts[0] + counts[1], total);
      assert.equal(await exportTaskFailures(files), 0);
      const names = await readdir(join(directory, 'recovered'));
      const lines = (await Promise.all(names.map(name => readFile(join(directory, 'recovered', name), 'utf8')))).join('').trim().split('\n').map(line => JSON.parse(line));
      assert.equal(lines.length, total); assert.equal(new Set(lines.map(line => line.id)).size, total);
      assert.ok(!JSON.stringify(lines).includes('private-'));
    });

    await t.test('background exporter works without workers and drains pending rows after restart', async () => {
      const previous = process.env.TASK_FAILURE_LOG_DIR;
      process.env.TASK_FAILURE_LOG_DIR = join(directory, 'automatic');
      let stop: (() => Promise<void>) | undefined;
      try {
        const id = randomUUID();
        await recordTaskFailure({ source: 'fixture:auto-export', taskId: id, error: new Error('fixture') });
        stop = startTaskFailureLogging();
        for (let attempt = 0; attempt < 100; attempt++) {
          const row = (await query('SELECT exported_at FROM task_failure_logs WHERE task_id=$1', [id]))!.rows[0];
          if (row.exported_at) break;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        assert.ok((await query('SELECT exported_at FROM task_failure_logs WHERE task_id=$1', [id]))!.rows[0].exported_at);
        await stop(); stop = undefined;
        const pending = randomUUID();
        await recordTaskFailure({ source: 'fixture:auto-export', taskId: pending, error: new Error('fixture restart') });
        stop = startTaskFailureLogging();
        await stop(); stop = undefined;
        const names = await readdir(process.env.TASK_FAILURE_LOG_DIR);
        const text = (await Promise.all(names.map(name => readFile(join(process.env.TASK_FAILURE_LOG_DIR!, name), 'utf8')))).join('');
        assert.ok(text.includes(id)); assert.ok(text.includes(pending));
      } finally {
        await stop?.();
        if (previous === undefined) delete process.env.TASK_FAILURE_LOG_DIR; else process.env.TASK_FAILURE_LOG_DIR = previous;
      }
    });
  } finally { await dispose(); await rm(directory, { recursive: true, force: true }); }
});
