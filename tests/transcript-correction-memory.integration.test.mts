import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, mock } from 'node:test';
import { buildApp } from '../apps/server/src/app.ts';
import { query, closeDatabase, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { closeRedis } from '../apps/server/src/infrastructure/redis.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { loadLearnedCorrections } from '../apps/server/src/modules/transcript-correction-memory.ts';

test('human save -> immutable edit history -> next task correction, with isolation, reversal and disable controls', {
  skip: !process.env.DATABASE_URL, timeout: 30000,
}, async () => {
  const workspaceId = randomUUID(), foreignWorkspaceId = randomUUID(), organizationId = randomUUID();
  const userId = randomUUID(), readerId = randomUUID(), productId = randomUUID(), otherProductId = randomUUID();
  const videoId = randomUUID(), assetId = randomUUID();
  const app = buildApp();
  const searchEnabled = process.env.DOUBAO_SEARCH_ENABLED;
  process.env.DOUBAO_SEARCH_ENABLED = 'false';
  const storageMock = mock.method(getObjectStorage(), 'readObject', async () => Buffer.from('isolated source fixture'));
  const networkMock = mock.method(globalThis, 'fetch', async () => { throw new Error('External AI must not be called'); });
  try {
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Transcript learning test']);
      for (const id of [workspaceId, foreignWorkspaceId]) {
        await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [id, organizationId, 'Transcript learning test']);
      }
      for (const [id, role] of [[userId, 'platform_admin'], [readerId, 'reviewer']]) {
        await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [id, id + '@verification.invalid', 'Proofreader']);
        await c.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [id, workspaceId, role]);
      }
      await c.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, foreignWorkspaceId]);
      for (const id of [productId, otherProductId]) {
        await c.query('INSERT INTO products(id,workspace_id,title,metadata) VALUES($1,$2,$3,$4::jsonb)',
          [id, workspaceId, '噗噗高光棒', JSON.stringify({ brand: '三资堂' })]);
      }
      await c.query("INSERT INTO assets(id,workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status) VALUES($1,$2,'fixture','fixture.mp4','video','video/mp4',1,'ready')", [assetId, workspaceId]);
      await c.query('INSERT INTO video_materials(id,workspace_id,product_id,asset_id,title) VALUES($1,$2,$3,$4,$5)',
        [videoId, workspaceId, productId, assetId, '原口播']);
    });
    const session = await createSession(userId, workspaceId), reader = await createSession(readerId, workspaceId);
    const foreign = await createSession(userId, foreignWorkspaceId);
    const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown, status = 200, token = session.token) => {
      const result = await app.inject({ method, url, headers: { authorization: 'Bearer ' + token }, ...(payload === undefined ? {} : { payload }) });
      assert.equal(result.statusCode, status, result.body);
      return result.json().data;
    };
    const createAnalysis = async (text: string) => {
      const taskId = randomUUID(), versionId = randomUUID();
      const transcript = { model: 'asr-fixture', text, segments: [{ start: 0, end: 2, text }] };
      await withTransaction(async c => {
        await c.query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,product_id,video_id,idempotency_key) VALUES($1,$2,'frame-analysis','succeeded',$3,$4,$5)", [taskId, workspaceId, productId, videoId, taskId]);
        await c.query('INSERT INTO generation_versions(id,workspace_id,task_id,version,parameters) VALUES($1,$2,$3,1,$4::jsonb)',
          [versionId, workspaceId, taskId, JSON.stringify({ analysisEvidence: { audioAnalyzed: true, videoId, inputAssetId: assetId, durationSeconds: 10,
            asrTranscript: transcript, transcript, transcriptReviewRequired: true } })]);
      });
      return { taskId, versionId, transcript };
    };
    const first = await createAnalysis('杉资堂的01号高光，只要19元，不掉粉');
    const confirmation = { analysisVersionId: first.versionId, expectedRevision: null, expectedProofreadRevision: null,
      segments: [{ start: 0, end: 2, text: '三资堂的01号高光，只要19元，不掉粉' }] };
    const url = '/api/v1/fission-pipeline/transcripts/' + first.taskId;
    assert.equal((await call('GET', '/api/v1/fission-pipeline/correction-memory?productId=' + productId)).items.length, 0);
    await call('POST', url + '/confirm', confirmation, 403, reader.token);
    await call('POST', url + '/confirm', { ...confirmation, analysisVersionId: randomUUID() }, 409);
    assert.equal((await call('GET', url + '/history')).items.length, 0);
    const confirmed = await call('POST', url + '/confirm', confirmation);
    const history = (await call('GET', url + '/history')).items;
    assert.equal(history.length, 1);
    assert.equal(history[0].before.segments[0].text, first.transcript.text);
    assert.equal(history[0].asr.segments[0].text, first.transcript.text);
    assert.equal(history[0].after.segments[0].text, confirmation.segments[0].text);
    assert.equal(history[0].confirmedBy, 'Proofreader');
    assert.ok(history[0].confirmedAt);
    await call('POST', url + '/confirm', confirmation, 409);
    const learned = await loadLearnedCorrections(workspaceId, { id: productId, title: '噗噗高光棒', brand: '三资堂' });
    assert.equal(learned.length, 1);
    assert.equal(learned[0].original, '杉资堂');
    assert.deepEqual(await loadLearnedCorrections(foreignWorkspaceId, { id: productId, title: '噗噗高光棒', brand: '三资堂' }), []);
    assert.deepEqual(await loadLearnedCorrections(workspaceId, { id: otherProductId, title: '噗噗高光棒', brand: '三资堂' }), []);
    const second = await createAnalysis('杉资堂的02号高光');
    const checked = await call('POST', '/api/v1/fission-pipeline/transcripts/' + second.taskId + '/proofread', {
      analysisVersionId: second.versionId, expectedProofreadRevision: null,
    });
    assert.equal(checked.transcript.text, '三资堂的02号高光');
    assert.equal(checked.asrTranscript.text, '杉资堂的02号高光');
    assert.equal(checked.proofread.corrections[0].basis, 'memory');
    const rules = (await call('GET', '/api/v1/fission-pipeline/correction-memory?productId=' + productId)).items;
    assert.equal(rules.length, 1);
    await call('DELETE', '/api/v1/fission-pipeline/correction-memory/' + rules[0].id, undefined, 403, reader.token);
    await call('DELETE', '/api/v1/fission-pipeline/correction-memory/' + rules[0].id, undefined, 404, foreign.token);
    assert.equal((await call('GET', '/api/v1/fission-pipeline/correction-memory?productId=' + productId, undefined, 200, foreign.token)).items.length, 0);
    await call('GET', url + '/history', undefined, 404, foreign.token);
    // Reversing a saved correction preserves both revisions but deactivates its memory.
    await call('POST', url + '/confirm', { ...confirmation, expectedRevision: confirmed.revision, segments: first.transcript.segments });
    assert.equal((await call('GET', url + '/history')).items.length, 2);
    assert.deepEqual(await loadLearnedCorrections(workspaceId, { id: productId, title: '噗噗高光棒', brand: '三资堂' }), []);
    await call('DELETE', '/api/v1/fission-pipeline/correction-memory/' + rules[0].id);
    assert.equal((await call('GET', '/api/v1/fission-pipeline/correction-memory?productId=' + productId)).items[0].enabled, false);
    // Explicit disable must also stop an active rule, without requiring a human reversal.
    const third = await createAnalysis('山资堂的03号高光');
    await call('POST', '/api/v1/fission-pipeline/transcripts/' + third.taskId + '/confirm', {
      analysisVersionId: third.versionId, expectedRevision: null, expectedProofreadRevision: null,
      segments: [{ start: 0, end: 2, text: '三资堂的03号高光' }],
    });
    const activeRule = (await loadLearnedCorrections(workspaceId, { id: productId, title: '噗噗高光棒', brand: '三资堂' }))[0];
    assert.equal(activeRule.original, '山资堂');
    await call('DELETE', '/api/v1/fission-pipeline/correction-memory/' + activeRule.id);
    assert.deepEqual(await loadLearnedCorrections(workspaceId, { id: productId, title: '噗噗高光棒', brand: '三资堂' }), []);
    const fourth = await createAnalysis('山资堂的04号高光');
    const disabledCheck = await call('POST', '/api/v1/fission-pipeline/transcripts/' + fourth.taskId + '/proofread', {
      analysisVersionId: fourth.versionId, expectedProofreadRevision: null,
    });
    assert.equal(disabledCheck.transcript.text, '山资堂的04号高光');
    assert.equal(disabledCheck.proofread.corrections.length, 0);
    assert.equal(networkMock.mock.callCount(), 0);
  } finally {
    storageMock.mock.restore(); networkMock.mock.restore();
    if (searchEnabled === undefined) delete process.env.DOUBAO_SEARCH_ENABLED; else process.env.DOUBAO_SEARCH_ENABLED = searchEnabled;
    await app.close();
    await withTransaction(async c => {
      for (const table of ['generation_versions', 'generation_tasks', 'video_materials', 'assets', 'products', 'audit_logs', 'sessions', 'memberships']) {
        await c.query('DELETE FROM ' + table + ' WHERE workspace_id=ANY($1::uuid[])', [[workspaceId, foreignWorkspaceId]]);
      }
      await c.query('DELETE FROM workspaces WHERE id=ANY($1::uuid[])', [[workspaceId, foreignWorkspaceId]]);
      await c.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[userId, readerId]]);
      await c.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
    });
    await closeRedis(); await closeDatabase();
  }
});
