import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { buildApp } from '../apps/server/src/app.js';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.js';
import { createSession } from '../apps/server/src/infrastructure/session.js';
import { getConfiguredAiProvider } from '../apps/server/src/infrastructure/ai-providers/configured-provider.js';
import { aiCapabilities, taskCapability } from '../apps/server/src/infrastructure/ai-providers/platform-config.js';
import { speechConfig, synthesizeSpeech, transcribeSpeech } from '../apps/server/src/infrastructure/ai-providers/speech.js';
import { configuredSpeechStatus } from '../apps/server/src/infrastructure/speech-diagnostics.js';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.js';
import { videoConfig } from '../apps/server/src/modules/fission-original.js';
import { billingTestDatabase } from './billing-test-database.mts';

test('independent platform capability configuration and effective routing', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const dispose = await billingTestDatabase();
  const previousRedis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  const app = buildApp(); app.log.level = 'silent';
  async function fixture(role: string) {
    const id = randomUUID(), workspaceId = randomUUID(), organizationId = randomUUID();
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Capability test']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Capability test']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@capability.invalid', 'Capability test']);
      await c.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
    });
    return { id, workspaceId, token: (await createSession(id, workspaceId)).token };
  }
  type User = Awaited<ReturnType<typeof fixture>>;
  async function call(user: User | null, method: 'GET' | 'PUT', url: string, payload?: unknown, expected = 200) {
    const r = await app.inject({ method, url, headers: user ? { authorization: 'Bearer ' + user.token } : {}, ...(payload === undefined ? {} : { payload }) });
    assert.equal(r.statusCode, expected, r.body);
    assert.ok(!r.body.includes('private-secret-'), 'responses never expose platform keys');
    return r.json().data;
  }
  const requests: { capability: string; url: string; authorization?: string; body: string }[] = [];
  const servers: ReturnType<typeof createServer>[] = [];
  const endpoints = new Map<string, string>();
  try {
    const admin = await fixture('platform_admin'), user = await fixture('brand_operator');
    for (const capability of aiCapabilities) {
      const server = createServer(async (req, res) => {
        let body = ''; for await (const chunk of req) body += chunk;
        requests.push({ capability, url: req.url!, authorization: req.headers.authorization, body });
        if (req.url?.endsWith('/content')) { const bytes = Buffer.alloc(128); bytes.write('ftyp', 4); res.end(bytes); }
        else if (req.url?.endsWith('/audio/speech')) { const wav = Buffer.alloc(44); wav.write('RIFF'); wav.write('WAVE', 8); res.end(wav); }
        else {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(req.url?.endsWith('/videos') ? { id: 'fixture-job', status: 'completed' }
            : req.url?.endsWith('/audio/transcriptions') ? { segments: [{ start: 0, end: 1, text: '商品口播' }] }
            : { id: 'fixture-chat', choices: [{ message: { content: '{"ok":true}' } }] }));
        }
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); servers.push(server);
      endpoints.set(capability, 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1');
    }
    const payload = (capability: string) => ({ baseUrl: endpoints.get(capability)!, model: capability + '-model', apiKey: 'private-secret-' + capability, enabled: true, ...(capability === 'speech' ? { voice: 'custom-voice' } : {}) });
    const path = (capability: string) => '/api/v1/admin/ai-capabilities/' + capability;
    await t.test('workspace connections sync safely and sharing remains an explicit choice', async () => {
      const ids = { chat: randomUUID(), audio: randomUUID(), video: randomUUID(), foreign: randomUUID(), disabled: randomUUID(), deleted: randomUUID(), empty: randomUUID() };
      for (const [name, id] of Object.entries(ids)) {
        await query(`INSERT INTO ai_model_configs(id,workspace_id,name,base_url,api_key,model,is_default,enabled,deleted_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, name === 'foreign' ? user.workspaceId : admin.workspaceId, name, endpoints.get('storyboard'), name === 'empty' ? null : 'private-secret-source-' + name, 'connection-' + name, name === 'chat', name !== 'disabled', name === 'deleted' ? new Date() : null]);
      }
      const values = { providers: { fission_audio: { enabled: true, publicConfig: { configId: ids.audio, transcriptionModel: 'existing-asr', speechModel: 'existing-tts', voice: 'existing-voice' } }, fission_video: { enabled: true, publicConfig: { configId: ids.video, model: 'existing-video' } } } };
      await query(`INSERT INTO workspace_settings(workspace_id,section,values,updated_by) VALUES($1,'api-credentials',$2::jsonb,$3)`, [admin.workspaceId, JSON.stringify(values), admin.id]);
      const list = await call(admin, 'GET', '/api/v1/admin/ai-capabilities');
      for (const entry of list.items) {
        assert.equal(entry.enabled, false); assert.equal(entry.configured, false);
        assert.deepEqual(new Set(entry.sources.map((source: { id: string }) => source.id)), new Set([ids.chat, ids.audio, ids.video, ids.empty]));
        assert.equal(entry.sources.find((source: { id: string }) => source.id === ids.empty).hasApiKey, false);
        const expected = ['transcription', 'speech'].includes(entry.capability) ? ids.audio : entry.capability === 'video_generation' ? ids.video : ids.chat;
        assert.equal(entry.suggestedSourceConfigId, expected);
      }
      assert.equal((await query('SELECT count(*) FROM platform_ai_capabilities'))!.rows[0].count, '0', 'reading suggestions never enables sharing');
      const asr = list.items.find((entry: { capability: string }) => entry.capability === 'transcription');
      assert.equal(asr.sources.find((source: { id: string }) => source.id === ids.audio).model, 'existing-asr');
      const tts = list.items.find((entry: { capability: string }) => entry.capability === 'speech');
      assert.equal(tts.sources.find((source: { id: string }) => source.id === ids.audio).model, 'existing-tts');
      assert.equal(tts.sources.find((source: { id: string }) => source.id === ids.audio).voice, 'existing-voice');
      const body = { baseUrl: endpoints.get('storyboard'), model: 'connection-chat', sourceConfigId: ids.chat, enabled: false };
      await call(user, 'PUT', path('storyboard'), body, 403);
      for (const sourceConfigId of [ids.foreign, ids.disabled, ids.deleted, ids.empty, randomUUID()]) await call(admin, 'PUT', path('storyboard'), { ...body, sourceConfigId }, 400);
      await call(admin, 'PUT', path('storyboard'), { ...body, baseUrl: 'https://other.invalid/v1' }, 400);
      await call(admin, 'PUT', path('storyboard'), { ...body, apiKey: 'private-secret-override' }, 400);
      await call(admin, 'PUT', path('storyboard'), body);
      assert.equal((await getConfiguredAiProvider(user.workspaceId, 'storyboard'))?.model, 'connection-foreign');
      await call(admin, 'PUT', path('storyboard'), { ...body, enabled: true });
      assert.equal((await getConfiguredAiProvider(user.workspaceId, 'storyboard'))?.model, 'connection-chat');
      await query('UPDATE ai_model_configs SET api_key=$2 WHERE id=$1', [ids.chat, 'private-secret-rotated']);
      await call(admin, 'PUT', path('storyboard'), { ...body, enabled: true });
      assert.equal((await query("SELECT api_key FROM platform_ai_capabilities WHERE capability='storyboard'"))!.rows[0].api_key, 'private-secret-rotated');
      for (const capability of ['transcription', 'speech', 'video_generation']) {
        const entry = list.items.find((item: { capability: string }) => item.capability === capability);
        const source = entry.sources.find((item: { id: string }) => item.id === entry.suggestedSourceConfigId);
        await call(admin, 'PUT', path(capability), { baseUrl: source.baseUrl, model: source.model, voice: source.voice, sourceConfigId: source.id, enabled: true });
      }
      assert.equal((await speechConfig(user.workspaceId, 'transcription')).transcriptionModel, 'existing-asr');
      assert.equal((await speechConfig(user.workspaceId, 'speech')).speechModel, 'existing-tts');
      assert.equal((await speechConfig(user.workspaceId, 'speech')).voice, 'existing-voice');
      assert.equal((await videoConfig(user.workspaceId)).model, 'existing-video');
      await call(admin, 'PUT', path('storyboard'), { ...body, enabled: false });
      assert.equal((await getConfiguredAiProvider(user.workspaceId, 'storyboard'))?.model, 'connection-foreign');
      assert.equal((await query('SELECT model FROM ai_model_configs WHERE id=$1', [ids.chat]))!.rows[0].model, 'connection-chat');
      const saved = await call(admin, 'GET', '/api/v1/admin/ai-capabilities');
      assert.equal(saved.items.find((item: { capability: string }) => item.capability === 'storyboard').configured, true);
      // Restore only these isolated fixtures before the existing routing scenarios.
      await query('DELETE FROM platform_ai_capabilities');
      await query('DELETE FROM ai_model_configs WHERE id=$1', [ids.foreign]);
      await query("DELETE FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials'", [admin.workspaceId]);
    });
    await t.test('administrator-only access, URL validation, and independent masked keys', async () => {
      await call(null, 'GET', '/api/v1/admin/ai-capabilities', undefined, 401);
      await call(user, 'GET', '/api/v1/admin/ai-capabilities', undefined, 403);
      await call(user, 'PUT', path('storyboard'), payload('storyboard'), 403);
      await call(admin, 'PUT', path('unknown'), payload('storyboard'), 400);
      await call(admin, 'PUT', path('storyboard'), { ...payload('storyboard'), apiKey: '' }, 400);
      for (const baseUrl of ['file:///tmp/api', 'https://user:secret@example.invalid', 'https://example.invalid?key=secret']) {
        await call(admin, 'PUT', path('storyboard'), { ...payload('storyboard'), baseUrl }, 400);
      }
      for (const capability of aiCapabilities) {
        const saved = await call(admin, 'PUT', path(capability), payload(capability));
        assert.equal(saved.saved, true);
        assert.deepEqual(saved.config, { capability, configured: true, baseUrl: endpoints.get(capability), model: capability + '-model', enabled: true, voice: capability === 'speech' ? 'custom-voice' : 'zf_001', hasApiKey: true, apiKeyMasked: 'priv****' + capability.slice(-4) });
        assert.equal(Object.hasOwn(saved.config, 'apiKey'), false);
      }
      await call(admin, 'PUT', path('storyboard'), { ...payload('storyboard'), apiKey: '' });
      const list = await call(admin, 'GET', '/api/v1/admin/ai-capabilities');
      assert.equal(list.items.length, 6);
      for (const entry of list.items) { assert.equal(entry.model, entry.capability + '-model'); assert.equal(entry.hasApiKey, true); assert.ok(entry.apiKeyMasked.includes('****')); }
      assert.equal((await query("SELECT api_key FROM platform_ai_capabilities WHERE capability='storyboard'"))!.rows[0].api_key, 'private-secret-storyboard');
    });
    await t.test('save responses match persisted enabled state and retain keys when toggled', async () => {
      for (const enabled of [false, true]) {
        const saved = await call(admin, 'PUT', path('storyboard'), { ...payload('storyboard'), baseUrl: endpoints.get('storyboard') + '/', apiKey: '', enabled });
        const list = await call(admin, 'GET', '/api/v1/admin/ai-capabilities');
        const row = list.items.find((item: { capability: string }) => item.capability === 'storyboard');
        assert.equal(saved.config.enabled, enabled);
        assert.equal(saved.config.baseUrl, endpoints.get('storyboard'));
        assert.equal(saved.config.hasApiKey, true);
        assert.equal(row.enabled, enabled);
        assert.equal(row.apiKeyMasked, saved.config.apiKeyMasked);
        assert.equal(list.items.filter((item: { enabled: boolean }) => item.enabled).length, enabled ? 6 : 5);
      }
    });
    await t.test('script, image analysis, and proofreading use separate providers', async () => {
      assert.equal(taskCapability('frame-analysis'), 'video_analysis');
      assert.equal(taskCapability('storyboard'), 'storyboard');
      assert.equal(taskCapability('product-video'), 'storyboard');
      assert.equal(taskCapability('batch-fission'), 'storyboard');
      for (const capability of ['storyboard', 'video_analysis', 'transcript_proofread'] as const) {
        const connection = await getConfiguredAiProvider(user.workspaceId, capability);
        assert.equal(connection?.model, capability + '-model');
        await connection!.provider.generate({ workspaceId: user.workspaceId, taskId: randomUUID(), taskType: 'storyboard', provider: 'openai-compatible', model: connection!.model, inputReferences: {}, parameters: {} });
        const sent = requests.filter(r => r.capability === capability).at(-1)!;
        assert.equal(sent.url, '/v1/chat/completions'); assert.equal(sent.authorization, 'Bearer private-secret-' + capability);
        assert.equal(JSON.parse(sent.body).model, capability + '-model');
      }
    });
    await t.test('transcription and synthesis use different keys, models, endpoints and voice', async () => {
      const asr = await speechConfig(user.workspaceId, 'transcription'), tts = await speechConfig(user.workspaceId, 'speech');
      assert.notEqual(asr.baseUrl, tts.baseUrl);
      const transcript = await transcribeSpeech(asr, Buffer.from('fixture-audio'), 2);
      assert.equal(transcript.model, 'transcription-model');
      assert.equal((await synthesizeSpeech(tts, '商品口播')).length, 44);
      const sent = requests.find(r => r.capability === 'transcription')!;
      assert.equal(sent.url, '/v1/audio/transcriptions'); assert.equal(sent.authorization, 'Bearer private-secret-transcription');
      assert.ok(sent.body.includes('transcription-model')); assert.ok(sent.body.includes('verbose_json'));
      const speech = requests.find(r => r.capability === 'speech')!;
      assert.equal(speech.authorization, 'Bearer private-secret-speech');
      assert.deepEqual(JSON.parse(speech.body), { model: 'speech-model', voice: 'custom-voice', input: '商品口播', response_format: 'wav' });
      const before = requests.length;
      const status = await configuredSpeechStatus({ ...tts, baseUrl: 'https://tts.invalid/v1' }, { ...asr, baseUrl: 'https://asr.invalid/v1' });
      assert.equal(status.verified, false); assert.equal(status.ready, true); assert.equal(requests.length, before);
      const effectiveStatus = await call(user, 'GET', '/api/v1/fission-pipeline/speech-status');
      assert.equal(effectiveStatus.ready, true); assert.equal(effectiveStatus.verified, false);
      assert.equal(requests.length, before, 'platform proxies do not require custom local gateway diagnostics');
      const settings = await call(user, 'GET', '/api/v1/fission-pipeline/config');
      assert.equal(settings.platformManaged, true); assert.equal(settings.canEdit, false); assert.equal(settings.canTest, false);
      assert.equal(settings.transcriptionModel, 'transcription-model'); assert.equal(settings.speechModel, 'speech-model');
      await call(admin, 'PUT', '/api/v1/fission-pipeline/config', { configId: '', transcriptionModel: 'override', speechModel: 'override', voice: 'override' }, 409);
    });
    await t.test('registered users receive effective video settings and actual video routing', async () => {
      const settings = await call(user, 'GET', '/api/v1/fission-pipeline/video-config');
      assert.equal(settings.configId, 'platform:video_generation'); assert.equal(settings.model, 'video_generation-model');
      assert.equal(settings.canEdit, false); assert.equal(settings.connections[0].id, settings.configId);
      const config = await videoConfig(user.workspaceId);
      assert.equal(config.apiKey, 'private-secret-video_generation');
      const result = await generateOriginalClip({ config, prompt: '商品镜头', reference: Buffer.from('image-fixture'), seconds: 4, onSubmitted: async id => { assert.equal(id, 'fixture-job'); } });
      assert.equal(result.bytes.toString('ascii', 4, 8), 'ftyp');
      const sent = requests.find(r => r.capability === 'video_generation')!;
      assert.equal(sent.url, '/v1/videos'); assert.equal(sent.authorization, 'Bearer private-secret-video_generation'); assert.ok(sent.body.includes('video_generation-model'));
      await call(admin, 'PUT', '/api/v1/fission-pipeline/video-config', { configId: 'platform:video_generation', model: 'video_generation-model', size: '1280x720', durationSeconds: 45 });
      const saved = await call(admin, 'GET', '/api/v1/fission-pipeline/video-config');
      assert.equal(saved.size, '1280x720'); assert.equal(saved.durationSeconds, 45);
      const stored = (await query("SELECT values->'providers'->'fission_video'->'publicConfig' AS value FROM workspace_settings WHERE workspace_id=$1", [admin.workspaceId]))!.rows[0].value;
      assert.equal(stored.configId, '', 'platform sentinel must not pollute fallback settings');
      await call(user, 'PUT', '/api/v1/fission-pipeline/video-config', { configId: settings.configId, model: settings.model, size: settings.size }, 403);
    });
    await t.test('disabled dedicated text capability restores generic then workspace fallback', async () => {
      await query('INSERT INTO ai_model_configs(workspace_id,name,base_url,api_key,model,is_default) VALUES($1,$2,$3,$4,$5,true)', [user.workspaceId, 'Fallback', endpoints.get('storyboard'), 'workspace-secret', 'workspace-model']);
      await call(admin, 'PUT', '/api/v1/admin/ai-config', { baseUrl: endpoints.get('storyboard'), apiKey: 'generic-secret', model: 'generic-model', enabled: true });
      await call(admin, 'PUT', path('storyboard'), { ...payload('storyboard'), enabled: false });
      assert.equal((await getConfiguredAiProvider(user.workspaceId, 'storyboard'))?.model, 'generic-model');
      assert.equal((await getConfiguredAiProvider(user.workspaceId, 'video_analysis'))?.model, 'video_analysis-model');
      await call(admin, 'PUT', '/api/v1/admin/ai-config', { baseUrl: endpoints.get('storyboard'), model: 'generic-model', enabled: false });
      assert.equal((await getConfiguredAiProvider(user.workspaceId, 'storyboard'))?.model, 'workspace-model');
    });
  } finally {
    await app.close();
    for (const server of servers) await new Promise<void>(resolve => server.close(() => resolve()));
    await dispose();
    if (previousRedis === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = previousRedis;
  }
});

