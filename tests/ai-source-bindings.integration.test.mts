import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getPlatformCapabilityConfig } from '../apps/server/src/infrastructure/ai-providers/platform-config.js';
import { generateOriginalClip, VideoProviderError } from '../apps/server/src/infrastructure/ai-providers/video.js';
import { assertOriginalVideoResume, videoExecutionFingerprint } from '../apps/server/src/modules/original-shot-service.js';
import { createQuote, grantCredits, reserveTask } from '../apps/server/src/modules/billing/service.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('source bindings, migration, billing and paid retry safety', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const previousRedis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const app = buildApp(); app.log.level = 'silent';
  let submits = 0;
  const server = createServer((req, res) => {
    req.resume();
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'safe-model' }] }));
    } else {
      submits++;
      res.statusCode = 403; res.setHeader('x-request-id', 'req-safe-123456');
      res.end(JSON.stringify({ error: { code: 'model_not_found', message: 'private-secret-rotated https://private.invalid prompt-private' } }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  async function fixture(role: string, existingWorkspace?: string) {
    const id = randomUUID(), workspaceId = existingWorkspace ?? randomUUID(), organizationId = randomUUID();
    await withTransaction(async c => {
      if (!existingWorkspace) {
        await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Binding fixture']);
        await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Binding fixture']);
      }
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@binding.invalid', 'Binding fixture']);
      await c.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
    });
    return { id, workspaceId, organizationId, token: (await createSession(id, workspaceId)).token };
  }
  type User = Awaited<ReturnType<typeof fixture>>;
  async function call(user: User, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, expected = 200) {
    const response = await app.inject({ method, url: '/api/v1/' + url, headers: { authorization: 'Bearer ' + user.token }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, expected, response.body);
    assert.ok(!response.body.includes('private-secret-'));
    return expected >= 400 ? response.json().error : response.json().data;
  }
  async function newTask(user: User) {
    const id = randomUUID();
    await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,created_by) VALUES($1,$2,'product-video','failed',$3,$4)", [id, user.workspaceId, id, user.id]);
    return id;
  }
  try {
    const admin = await fixture('platform_admin'), outsider = await fixture('platform_admin');
    const editor = await fixture('brand_operator', admin.workspaceId);
    const source = await call(admin, 'POST', 'ai-model-configs', { name: 'Shared video', baseUrl, model: 'safe-model', apiKey: 'private-secret-initial' }, 201);
    const foreign = await call(outsider, 'POST', 'ai-model-configs', { name: 'Foreign', baseUrl, model: 'safe-model', apiKey: 'private-secret-foreign' }, 201);
    const sourcePath = 'ai-model-configs/' + source.id;
    const capabilityPath = 'admin/ai-capabilities/video_generation';
    await t.test('binding stores an authorized reference only and rejects copied fields', async () => {
      await call(admin, 'PUT', capabilityPath, { enabled: true, sourceConfigId: foreign.id }, 400);
      await call(editor, 'PUT', capabilityPath, { enabled: true, sourceConfigId: source.id }, 403);
      await call(admin, 'PUT', capabilityPath, { enabled: true, sourceConfigId: source.id, model: 'override' }, 400);
      const result = await call(admin, 'PUT', capabilityPath, { enabled: true, sourceConfigId: source.id });
      assert.equal(result.config.sourceStatus, 'bound'); assert.equal(result.config.sourceRevision, 1);
      const stored = (await query("SELECT source_config_id,base_url,model,api_key FROM platform_ai_capabilities WHERE capability='video_generation'"))!.rows[0];
      assert.deepEqual(stored, { source_config_id: source.id, base_url: '', model: '', api_key: null });
      assert.equal((await getPlatformCapabilityConfig('video_generation'))?.apiKey, 'private-secret-initial');
    });
    await t.test('referenced sources require confirmation and cannot be deleted, even when sharing is disabled', async () => {
      assert.equal((await call(admin, 'GET', 'ai-model-configs')).items[0].boundCapabilities[0], 'video_generation');
      await call(admin, 'PATCH', sourcePath, { model: 'next-model' }, 409);
      await call(editor, 'PATCH', sourcePath, { model: 'next-model', confirmSharedChange: true }, 403);
      await call(admin, 'DELETE', sourcePath, undefined, 409);
      await call(admin, 'PUT', capabilityPath, { enabled: false });
      await call(admin, 'DELETE', sourcePath, undefined, 409);
      await call(admin, 'PUT', capabilityPath, { enabled: true });
    });
    await t.test('edits resolve live without resaving sharing and revision tracks execution changes only', async () => {
      const renamed = await call(admin, 'PATCH', sourcePath, { name: 'Renamed shared video' });
      assert.equal(renamed.revision, 1);
      const edited = await call(admin, 'PATCH', sourcePath, { model: 'next-model', apiKey: 'private-secret-rotated', baseUrl: baseUrl + '/v1', confirmSharedChange: true });
      assert.equal(edited.revision, 2);
      const config = await getPlatformCapabilityConfig('video_generation');
      assert.equal(config?.apiKey, 'private-secret-rotated'); assert.equal(config?.model, 'next-model');
      assert.equal(config?.baseUrl, baseUrl + '/v1'); assert.equal(config?.identity.sourceName, 'Renamed shared video');
      assert.equal(config?.identity.sourceRevision, 2);
      await call(admin, 'PATCH', sourcePath, { enabled: false, confirmSharedChange: true });
      await assert.rejects(() => getPlatformCapabilityConfig('video_generation'), { code: 'PLATFORM_AI_SOURCE_UNAVAILABLE' });
      const view = await call(admin, 'GET', 'admin/ai-capabilities');
      assert.equal(view.items.find((x: { capability: string }) => x.capability === 'video_generation').sourceStatus, 'unavailable');
      await call(admin, 'PATCH', sourcePath, { enabled: true, confirmSharedChange: true });
      assert.equal((await getPlatformCapabilityConfig('video_generation'))?.identity.sourceRevision, 4);
    });
    await t.test('model list probe is read-only and submission diagnostics never expose upstream echoes', async () => {
      const probe = await call(admin, 'POST', sourcePath + '/test-connection');
      assert.equal(probe.modelAvailable, false); assert.equal(submits, 0);
      const config = { ...(await getPlatformCapabilityConfig('video_generation'))!, configId: 'platform:video_generation', size: '720x1280' as const, durationSeconds: 5 };
      await assert.rejects(() => generateOriginalClip({ config, prompt: 'private prompt', reference: Buffer.from('image'), seconds: 5, onSubmitted: async () => assert.fail('Rejected request cannot save a job'), timeoutMs: 1000 }), error => {
        assert.ok(error instanceof VideoProviderError);
        assert.equal(error.httpStatus, 403); assert.equal(error.stage, 'submit');
        assert.equal(error.upstreamCode, 'model_not_found'); assert.equal(error.upstreamRequestId, 'req-safe-123456');
        assert.doesNotMatch(JSON.stringify(error), /private-secret|private\.invalid|prompt-private/);
        return true;
      });
      assert.equal(submits, 1, 'a rejected POST is never automatically retried');
    });
    await t.test('paid jobs stay with the same execution config and uncertain jobs block duplicate payment', async () => {
      const taskId = await newTask(admin);
      const config = { ...(await getPlatformCapabilityConfig('video_generation'))!, configId: 'platform:video_generation', size: '720x1280' as const, durationSeconds: 5 };
      await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_job_id,provider_config_fingerprint) VALUES($1,$2,1,1,$3,$4,$5)', [admin.workspaceId, taskId, 'test', 'paid-job', videoExecutionFingerprint(config)]);
      assert.equal(await assertOriginalVideoResume(admin.workspaceId, taskId, config), true);
      assert.equal(await assertOriginalVideoResume(outsider.workspaceId, taskId, config), false);
      for (const changed of [{ ...config, model: 'different' }, { ...config, baseUrl: 'https://different.invalid' }, { ...config, apiKey: 'rotated' }, { ...config, identity: { ...config.identity, sourceConfigId: randomUUID() } }]) {
        await assert.rejects(() => assertOriginalVideoResume(admin.workspaceId, taskId, changed), { code: 'VIDEO_RESUME_CONFIG_CHANGED' });
      }
      await query('UPDATE fission_original_shots SET provider_config_fingerprint=NULL WHERE task_id=$1', [taskId]);
      await assert.rejects(() => assertOriginalVideoResume(admin.workspaceId, taskId, config), { code: 'VIDEO_RESUME_CONFIG_CHANGED' });
      const uncertain = await newTask(admin);
      await query('INSERT INTO fission_original_shots(workspace_id,task_id,variant_index,shot_index,plan_hash,provider_config_fingerprint) VALUES($1,$2,1,1,$3,$4)', [admin.workspaceId, uncertain, 'test', videoExecutionFingerprint(config)]);
      await assert.rejects(() => assertOriginalVideoResume(admin.workspaceId, uncertain, config, undefined, true), { code: 'VIDEO_SUBMISSION_UNCERTAIN' });
      await query('UPDATE fission_original_shots SET provider_config_fingerprint=NULL WHERE task_id=$1', [uncertain]);
      assert.equal(await assertOriginalVideoResume(admin.workspaceId, uncertain, config, undefined, true), false);
    });
    await t.test('a changed source model invalidates a confirmed billing quote before reserving credits', async () => {
      await withTransaction(async c => {
        await c.query('INSERT INTO platform_billing_operators(user_id) VALUES($1)', [admin.id]);
        await c.query("INSERT INTO billing_accounts(organization_id,owner_user_id,plan_code,subscription_until) VALUES($1,$2,'team',now()+interval '30 days')", [admin.organizationId, admin.id]);
        await grantCredits(c, { organizationId: admin.organizationId, workspaceId: admin.workspaceId, actorId: admin.id, credits: 10000, kind: 'gift', key: 'binding-test', note: 'Test' });
      });
      const spec = { type: 'product-video', parameters: { renderMode: 'ai-original', durationSeconds: 5 } };
      const quote = await withTransaction(c => createQuote(c, admin, spec));
      await call(admin, 'PATCH', sourcePath, { model: 'another-model', confirmSharedChange: true });
      const taskId = await newTask(admin);
      await assert.rejects(() => withTransaction(c => reserveTask(c, admin, taskId, spec, quote.id!)), { code: 'BILLING_QUOTE_MISMATCH' });
      assert.equal((await query('SELECT count(*)::int AS count FROM billing_reservations WHERE task_id=$1', [taskId]))!.rows[0].count, 0);
      const fresh = await withTransaction(c => createQuote(c, admin, spec));
      await withTransaction(c => reserveTask(c, admin, taskId, spec, fresh.id!));
      assert.equal((await query('SELECT count(*)::int AS count FROM billing_reservations WHERE task_id=$1', [taskId]))!.rows[0].count, 1);
    });
    await t.test('migration links only unique exact matches in the last editor administrator scope', async () => {
      const migration = await readFile(new URL('../apps/server/migrations/postgres/0068_platform_ai_source_bindings.sql', import.meta.url), 'utf8');
      const start = migration.indexOf('WITH matches AS ('), end = migration.indexOf('\nALTER TABLE platform_ai_capabilities ADD CONSTRAINT');
      const autoBind = migration.slice(start, end);
      const unique = randomUUID(), duplicate = randomUUID(), extra = randomUUID(), unauthorized = randomUUID();
      for (const [id, owner, model] of [[unique, admin.workspaceId, 'unique'], [duplicate, admin.workspaceId, 'duplicate'], [extra, admin.workspaceId, 'duplicate'], [unauthorized, outsider.workspaceId, 'foreign']]) {
        await query('INSERT INTO ai_model_configs(id,workspace_id,name,base_url,model,api_key) VALUES($1,$2,$3,$4,$5,$6)', [id, owner, 'Migration-' + id, baseUrl, model, 'migration-key']);
      }
      for (const [capability, model] of [['storyboard', 'unique'], ['speech', 'duplicate'], ['transcription', 'foreign'], ['video_analysis', 'conflict']]) {
        await query('INSERT INTO platform_ai_capabilities(capability,base_url,model,api_key,enabled,updated_by) VALUES($1,$2,$3,$4,true,$5)', [capability, baseUrl + '/', model, 'migration-key', admin.id]);
      }
      await query(autoBind);
      const rows = (await query('SELECT capability,source_config_id,model FROM platform_ai_capabilities'))!.rows;
      assert.equal(rows.find(x => x.capability === 'storyboard').source_config_id, unique);
      for (const capability of ['speech', 'transcription', 'video_analysis']) assert.equal(rows.find(x => x.capability === capability).source_config_id, null);
      assert.equal(rows.find(x => x.capability === 'video_analysis').model, 'conflict');
    });
    await t.test('unbinding while disabled permits deletion and never restores a stale copied model', async () => {
      await call(admin, 'PUT', capabilityPath, { enabled: false, sourceConfigId: null });
      await call(admin, 'DELETE', sourcePath);
      assert.equal(await getPlatformCapabilityConfig('video_generation'), null);
      await call(admin, 'PUT', capabilityPath, { enabled: true }, 400);
    });
  } finally {
    await app.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await dispose();
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
  }
});
