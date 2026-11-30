import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { selectQualityResilience } from '../apps/server/src/modules/quality-resilience-rollout.ts';
import { readFile } from 'node:fs/promises';
import { withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { assertQualityDispatchAllowed, assertCurrentQualityDispatchAllowed } from '../apps/server/src/infrastructure/quality-resilience-dispatch.ts';
import { withGenerationExecution } from '../apps/server/src/infrastructure/generation-execution.ts';

test('quality resilience rollout is independent, default-off, tenant-isolated and administrator-audited', { skip: !process.env.DATABASE_URL, timeout: 90000 }, async () => {
  const dispose = await billingTestDatabase(), app = buildApp(), org = randomUUID(), workspace = randomUUID(), other = randomUUID();
  app.log.level = 'silent';
  try {
    await query("INSERT INTO organizations(id,name) VALUES($1,'Resilience fixture')", [org]);
    for (const id of [workspace, other]) await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')", [id, org]);
    const session = async (role: string, scope = workspace) => {
      const id = randomUUID(); await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')", [id, id + '@fixture.invalid']);
      await query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, scope, role]);
      if (role === 'platform_admin') await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [id]);
      return (await createSession(id, scope)).token;
    };
    const admin = await session('platform_admin'), reader = await session('brand_operator'), otherAdmin = await session('platform_admin', other);
    const endpoint = '/api/v1/fission-pipeline/quality-resilience';
    const call = (token: string, method: 'GET' | 'PUT', payload?: unknown) => app.inject({ method, url: endpoint + (method === 'PUT' ? '/rollout' : ''),
      headers: { authorization: 'Bearer ' + token }, ...(payload ? { payload } : {}) });
    assert.deepEqual((await call(admin, 'GET')).json().data.rollout, { enabled: false, percentage: 0, revision: 0 });
    assert.equal(await selectQualityResilience(workspace, 'board'), undefined);
    const body = { enabled: true, percentage: 100, expectedRevision: 0 };
    assert.equal((await call(reader, 'PUT', body)).statusCode, 403);
    assert.equal((await call(admin, 'PUT', body)).statusCode, 200);
    assert.equal((await call(admin, 'PUT', body)).statusCode, 409);
    assert.equal((await call(admin, 'PUT', { ...body, percentage: 101, expectedRevision: 1 })).statusCode, 400);
    assert.equal((await call(admin, 'PUT', { ...body, optionalDimensions: ['action'], expectedRevision: 1 })).statusCode, 400);
    assert.equal((await call(otherAdmin, 'GET')).json().data.rollout.enabled, false);
    assert.equal(await selectQualityResilience(workspace, 'board'), 1);
    assert.equal(await selectQualityResilience(other, 'board'), undefined);
    assert.equal(await selectQualityResilience(workspace, undefined), undefined);
    assert.equal((await call(admin, 'PUT', { enabled: true, percentage: 0, expectedRevision: 1 })).statusCode, 200);
    assert.equal(await selectQualityResilience(workspace, 'board'), undefined);
    assert.equal((await call(admin, 'PUT', { enabled: false, percentage: 100, expectedRevision: 2 })).statusCode, 200);
    assert.equal(await selectQualityResilience(workspace, 'board'), undefined);
    assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE workspace_id=$1 AND action='quality.resilience.rollout.update'", [workspace]))!.rows[0].n, 3);
    assert.equal((await query('SELECT 1 FROM reference_analysis_rollouts WHERE workspace_id=$1', [workspace]))!.rowCount, 0, 'independent from source analysis rollout');
    const dispatch = (token: string, payload: unknown) => app.inject({ method: 'PUT', url: endpoint + '/dispatch', headers: { authorization: 'Bearer ' + token }, payload });
    assert.deepEqual((await call(admin, 'GET')).json().data.dispatch, { paused: false, revision: 0 });
    assert.equal((await dispatch(reader, { paused: true, expectedRevision: 0 })).statusCode, 403);
    assert.equal((await dispatch(admin, { paused: true, expectedRevision: 0, percentage: 100 })).statusCode, 400);
    assert.equal((await dispatch(admin, { paused: true, expectedRevision: 0 })).statusCode, 200);
    assert.equal((await dispatch(admin, { paused: false, expectedRevision: 0 })).statusCode, 409);
    assert.deepEqual((await call(otherAdmin, 'GET')).json().data.dispatch, { paused: false, revision: 0 });
    const task = async (version: number | undefined, scope = workspace) => {
      const id = randomUUID(), token = randomUUID(), snapshot = { outputQualityPolicy: { ...(version === undefined ? {} : { qualityResilienceVersion: version }) } };
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,input_snapshot,execution_token) VALUES($1,$2,'product-video','running',$3,'{}'::jsonb,$4::jsonb,$5)", [id,scope,randomUUID(),JSON.stringify(snapshot),token]);
      return { id, token, snapshot };
    };
    const current = await task(2), historical = await task(undefined), foreign = await task(2, other), future = await task(3);
    await assert.rejects(() => assertQualityDispatchAllowed(workspace,current.id), { code: 'QUALITY_RESILIENCE_DISPATCH_PAUSED' });
    await assert.rejects(() => withGenerationExecution(current.token, assertCurrentQualityDispatchAllowed), { code: 'QUALITY_RESILIENCE_DISPATCH_PAUSED' });
    await assertQualityDispatchAllowed(workspace,historical.id);
    await assertQualityDispatchAllowed(other,foreign.id);
    await assert.rejects(() => assertQualityDispatchAllowed(workspace,future.id), { code: 'QUALITY_RESILIENCE_VERSION_UNSUPPORTED' });
    assert.deepEqual((await query('SELECT input_snapshot FROM generation_tasks WHERE id=$1',[current.id]))!.rows[0].input_snapshot,current.snapshot);
    assert.equal((await dispatch(admin, { paused: false, expectedRevision: 1 })).statusCode, 200);
    await assertQualityDispatchAllowed(workspace,current.id);
    assert.equal((await query("SELECT count(*)::int AS n FROM audit_logs WHERE workspace_id=$1 AND action='quality.resilience.dispatch.update'", [workspace]))!.rows[0].n, 2);
  } finally { await app.close(); await dispose(); }
});

test('0131 expands the 0130 schema without modifying paid task snapshots and can recover an aborted DDL transaction', { skip: !process.env.DATABASE_URL, timeout: 90000 }, async () => {
  const dispose = await billingTestDatabase({ throughMigration: '0130_reference_lookup_not_dispatched_recovery.sql' });
  try {
    const sql = await readFile(new URL('../apps/server/migrations/postgres/0131_quality_resilience_rollout.sql', import.meta.url), 'utf8');
    const task = randomUUID(), org = randomUUID(), workspace = randomUUID(), snapshot = { version: 1, outputQualityPolicy: { version: 1, maxReviewCalls: 1, maxAutomaticVideoRegenerations: 0 } };
    await query("INSERT INTO organizations(id,name) VALUES($1,'Migration fixture')", [org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,'Fixture')", [workspace, org]);
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters,input_snapshot) VALUES($1,$2,'product-video','failed',$3,'{}'::jsonb,$4::jsonb)", [task, workspace, randomUUID(), JSON.stringify(snapshot)]);
    await assert.rejects(() => withTransaction(async client => { await client.query(sql); throw new Error('Injected migration interruption'); }));
    assert.equal((await query("SELECT to_regclass('commerce.quality_resilience_rollouts') AS name"))!.rows[0].name, null);
    await withTransaction(client => client.query(sql));
    assert.equal((await query('SELECT input_snapshot FROM generation_tasks WHERE id=$1', [task]))!.rows[0].input_snapshot.version, 1);
    assert.deepEqual((await query('SELECT input_snapshot FROM generation_tasks WHERE id=$1', [task]))!.rows[0].input_snapshot, snapshot);
    assert.equal(await selectQualityResilience(workspace, 'historical-task'), undefined);
  } finally { await dispose(); }
});
