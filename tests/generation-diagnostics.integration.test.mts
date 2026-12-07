import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';

test('platform diagnostics preserve generation data and isolate private task access', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase(), app = buildApp();
  app.log.level = 'silent';
  try {
    const org = randomUUID(), workspace = randomUUID(), other = randomUUID();
    const owner = randomUUID(), peer = randomUUID(), admin = randomUUID(), task = randomUUID(), foreignTask = randomUUID();
    await query("INSERT INTO organizations(id,name) VALUES($1,'Diagnostic fixture')", [org]);
    await query("INSERT INTO workspaces(id,organization_id,name) VALUES($1,$3,'First'),($2,$3,'Second')", [workspace, other, org]);
    for (const id of [owner, peer, admin]) await query("INSERT INTO users(id,email,display_name) VALUES($1,$2,'Fixture')", [id,id+'@test.invalid']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$3,'brand_operator'),($2,$3,'tenant_admin'),($1,$4,'brand_operator')", [owner,peer,workspace,other]);
    await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [admin]);
    const tokens = { owner: (await createSession(owner,workspace)).token, peer: (await createSession(peer,workspace)).token, admin: (await createSession(admin,null)).token };
    const parameters = { transitionMode: 'tail-reference', durationSeconds: 30, apiKey: 'private-parameter' };
    const providerResult = { metadata: { videoAttempt: { stage: 'submit', model: 'fixture', upstreamRequestId: 'request-1', secret: 'private-result' },
      pendingStoryboard: { plan: { secret: 'private-script' } }, storyboardCheckpoint: { variants: [{ secret: 'private-checkpoint' }] } }, rawResponse: { usage: { total_tokens: 42, secret: 'private-usage' } } };
    await query(`INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key,error_code,error_message,parameters,provider_result,cost_amount,cost_currency)
      VALUES($1,$2,$3,'product-video','failed',$1::uuid::text,'VIDEO_SUBMISSION_UNCERTAIN','api_key=private-key https://private.invalid/path sk-privatecredential',$4::jsonb,$5::jsonb,0.43,'CNY')`, [task,workspace,owner,JSON.stringify(parameters),JSON.stringify(providerResult)]);
    await query("INSERT INTO generation_tasks(id,workspace_id,created_by,task_type,status,idempotency_key) VALUES($1,$2,$3,'storyboard','failed',$1::uuid::text)", [foreignTask,other,owner]);
    await query(`INSERT INTO generation_creative_requests(workspace_id,task_id,variant_index,stage,binding,request_hash,status,owner_token,error_code,result)
      VALUES($1,$2,1,'audit','fixture',repeat('a',64),'failed',$4,'AI_OUTPUT_SCHEMA_INVALID',$3::jsonb)`, [workspace,task,JSON.stringify({metadata:{outputIssues:[{path:'/warnings',message:'private-provider-error'},{path:'/https://private.invalid'}]},rawResponse:'private-provider-response'}),randomUUID()]);
    const call = async (path: string, token = tokens.admin, method = 'GET', body?: unknown, status = 200) => {
      const response = await app.inject({ method: method as any, url: '/api/v1/'+path, headers: token ? { authorization: 'Bearer '+token } : {}, ...(body === undefined ? {} : {payload:body}) });
      assert.equal(response.statusCode,status,response.body);
      return response.json().data;
    };
    const base = 'platform/generation-diagnostics';
    const snapshot = async () => (await query('SELECT to_jsonb(t) AS data FROM generation_tasks t ORDER BY id'))!.rows;
    const before = await snapshot();
    await t.test('only platform administrators have diagnostics access, even without an active workspace', async () => {
      await call(base,'','GET',undefined,401);
      await call(base,tokens.owner,'GET',undefined,403);
      await call(base,tokens.peer,'GET',undefined,403);
      assert.equal((await call(base)).total,2);
      assert.equal((await call(base+'/options')).workspaces.length,2);
      await call(base+'/'+task,tokens.peer,'GET',undefined,403);
      await call(base+'/'+randomUUID(),tokens.admin,'GET',undefined,404);
    });
    await t.test('filters and pagination use the same scope; invalid date range is rejected', async () => {
      const data = await call(base+'?page=1&pageSize=1');
      assert.equal(data.items.length,1); assert.equal(data.total,2); assert.equal(data.pageInfo.hasNextPage,true);
      assert.equal((await call(base+'?workspaceId='+workspace+'&type=product-video&stage=submit&errorCode=VIDEO_SUBMISSION_UNCERTAIN')).total,1);
      assert.equal((await call(base+'?workspaceId='+other+'&type=product-video')).total,0);
      await call(base+'?from=2026-11-27T00:00:00Z&to=2026-11-26T00:00:00Z',tokens.admin,'GET',undefined,400);
    });
    await t.test('diagnostic evidence is whitelisted and redacted, not a raw configuration dump', async () => {
      const data = await call(base+'/'+task), text = JSON.stringify(data);
      for (const secret of ['private-key','private.invalid','sk-privatecredential','private-parameter','private-result','private-usage','private-script','private-checkpoint','private-provider-error','private-provider-response','costAmount','costCurrency']) assert.ok(!text.includes(secret),secret);
      assert.deepEqual(data.usage,{total_tokens:42}); assert.equal(data.transitionMode,'tail-reference'); assert.equal(data.durationSeconds,30);
      assert.match(data.recovery,/禁止直接重新提交/);
      assert.equal(data.attempt.upstreamRequestId,'request-1');
      assert.equal(data.structuredGeneration.pendingScript,true); assert.equal(data.structuredGeneration.completedScripts,1);
      assert.deepEqual(data.structuredGeneration.stages,[{variant:1,stage:'audit',used:1,limit:3,failed:1,formatFailures:1,uncertain:0,paths:['/warnings']}]);
    });
    await t.test('ordinary task APIs retain creator privacy and honor type filters', async () => {
      assert.equal((await call('generation-tasks',tokens.peer)).total,0);
      await call('generation-tasks/'+task,tokens.peer,'GET',undefined,404);
      assert.equal((await call('generation-tasks?type=storyboard',tokens.owner)).total,0);
      assert.equal((await call('generation-tasks?type=product-video',tokens.owner)).total,1);
    });
    await t.test('handling updates are idempotent, versioned, audited and restricted to admin assignees', async () => {
      const path = base+'/'+task+'/events';
      const body = {status:'processing',assigneeId:admin,note:'Checking api_key=secret-note',version:0,requestKey:randomUUID(),taskRevision:(await call(base+'/'+task)).taskRevision};
      await call(path,tokens.owner,'POST',body,403);
      await call(path,tokens.admin,'POST',{...body,assigneeId:owner},400);
      await Promise.all([call(path,tokens.admin,'POST',body),call(path,tokens.admin,'POST',body)]);
      let detail = await call(base+'/'+task);
      assert.equal(detail.version,1); assert.equal(detail.history.length,1); assert.ok(!detail.history[0].note.includes('secret-note'));
      await call(path,tokens.admin,'POST',{...body,note:'Changed request'},409);
      await call(path,tokens.admin,'POST',{...body,requestKey:randomUUID()},409);
      await call(path,tokens.admin,'POST',{...body,version:1,status:'resolved',note:'Checked provider evidence',requestKey:randomUUID()});
      detail = await call(base+'/'+task); assert.equal(detail.handling,'resolved'); assert.equal(detail.status,'failed'); assert.equal(detail.history.length,2);
      assert.equal((await call(base+'?handling=resolved&assigneeId='+admin)).total,1);
      assert.equal((await query("SELECT count(*)::int n FROM audit_logs WHERE action='generation.diagnostic.update'"))!.rows[0].n,2);
    });
    await t.test('retired estimates do not delete history or create generation work', async () => {
      await call('analytics/ai-cost',tokens.admin,'GET',undefined,410);
      await call('analytics/ai-cost',tokens.owner,'GET',undefined,403);
      assert.deepEqual(await snapshot(),before);
      assert.equal((await query('SELECT count(*)::int n FROM fission_original_shots'))!.rows[0].n,0);
      assert.equal((await query("SELECT count(*)::int n FROM outbox_events WHERE topic='generation-tasks'"))!.rows[0].n,0);
    });
    await t.test('a later execution invalidates the old resolution without losing history', async () => {
      const previous = await call(base+'/'+task);
      await query("UPDATE generation_tasks SET retry_count=retry_count+1,updated_at=now() WHERE id=$1", [task]);
      const current = await call(base+'/'+task);
      assert.equal(current.handling,'pending'); assert.equal(current.history.length,2);
      assert.notEqual(current.taskRevision,previous.taskRevision);
      await call(base+'/'+task+'/events',tokens.admin,'POST',{status:'resolved',assigneeId:admin,note:'Stale execution',version:previous.version,requestKey:randomUUID(),taskRevision:previous.taskRevision},409);
      assert.equal((await call(base+'?handling=pending&workspaceId='+workspace)).total,1);
    });
  } finally { await app.close(); await dispose(); }
});
