import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { originalShot } from '../apps/server/src/modules/original-shot-service.ts';
import { VideoProviderError } from '../apps/server/src/infrastructure/ai-providers/video.ts';
import { startShotSubmission } from '../apps/server/src/modules/original-shot-attempts.ts';

test('shot checkpoints distinguish explicit no-dispatch rejections from uncertain submissions', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async () => {
  const restoreDatabase = await billingTestDatabase();
  let status = 400, code = 'invalid_request_error', dispatch = '', creates = 0;
  const server = createServer((req, res) => {
    creates++; req.resume();
    res.writeHead(status, { 'x-video-dispatch': dispatch, 'x-request-id': 'fixture-request-123' });
    res.end(JSON.stringify({ error: { code, message: 'fixture rejection' } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const organizationId = randomUUID(), workspaceId = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Submission fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Submission fixture']);
    for (const scenario of [
      { status: 400, code: 'invalid_request_error', dispatch: '', rejected: true },
      { status: 409, code: 'video_pricing_changed', dispatch: 'rejected', rejected: true },
      { status: 409, code: 'video_pricing_changed', dispatch: '', rejected: false },
      { status: 503, code: 'invalid_request_error', dispatch: '', rejected: false },
    ]) {
      ({ status, code, dispatch } = scenario);
      const taskId = randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key) VALUES($1,$2,'product-video','running',$3)", [taskId, workspaceId, randomUUID()]);
      const input = {
        workspaceId, taskId, variantIndex: 1,
        shot: { index: 1, durationSeconds: 5, visual: 'Cup', videoPrompt: 'Cup on a desk', voiceover: 'Cup', sellingPoint: '500ml', factIds: [1] },
        brief: { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: [randomUUID()] },
        config: { configId: randomUUID(), model: 'fixture-video', size: '720x1280' as const, durationSeconds: 5,
          baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port, apiKey: 'fixture-secret' },
        reference: Buffer.from('fixture-image'), onProgress: async () => undefined,
      };
      const before = creates;
      await assert.rejects(() => originalShot(input), error => {
        assert.ok(error instanceof VideoProviderError);
        assert.equal(error.submissionRejected, scenario.rejected);
        assert.equal(error.configuration?.size, '720x1280');
        assert.equal(error.configuration?.seconds, 5);
        assert.equal(error.upstreamRequestId, 'fixture-request-123');
        return true;
      });
      const pending = (await query('SELECT 1 FROM fission_original_shots WHERE task_id=$1', [taskId]))!.rowCount;
      assert.equal(pending, scenario.rejected ? 0 : 1);
      if (scenario.rejected) {
        await assert.rejects(() => originalShot(input), error => error instanceof VideoProviderError && error.submissionRejected);
        assert.equal(creates, before + 2, 'explicit retry can submit again only after confirmed rejection');
      } else {
        await assert.rejects(() => originalShot(input), error => error instanceof Error && 'code' in error && error.code === 'VIDEO_SUBMISSION_UNCERTAIN');
        assert.equal(creates, before + 1, 'unknown outcome blocks a second paid submission');
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await restoreDatabase();
  }
});

test('Seedance checkpoint lifecycle keeps quotes, paid jobs and local billing independent', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async t => {
  const restoreDatabase = await billingTestDatabase();
  let mode = '', quotes = 0, creates = 0, polls = 0;
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === '/v1/sub2api/videos/pricing') {
      quotes++;
      if (mode === 'quote-http-error') { res.statusCode = 503; res.end('{}'); }
      else if (mode === 'quote-invalid-parameter') {
        res.statusCode = 400;
        res.end(JSON.stringify({ type: 'invalid_request_error', message: 'Decode video pricing request (maximum 4096 bytes): json: unknown field "generate_audio"' }));
      }
      else if (mode === 'invalid-quote') res.end('{}');
      else res.end(JSON.stringify({ pricing_version: 'private-quote-token', amount_usd: 999 }));
    } else if (req.method === 'POST') {
      creates++;
      if (mode === 'rejected') {
        res.writeHead(409, { 'x-video-dispatch': 'rejected' });
        res.end(JSON.stringify({ error: { code: 'video_pricing_changed' } }));
      } else if (mode === 'uncertain') { res.statusCode = 503; res.end('{}'); }
      else res.end(JSON.stringify({ id: 'saved-paid-job', status: 'queued', seconds: mode === 'duration-mismatch' ? 8 : 5 }));
    } else {
      polls++;
      res.end(JSON.stringify({ id: 'saved-paid-job', status: mode === 'cancelled' ? 'cancelled' : 'failed', seconds: 5 }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const realFetch = globalThis.fetch;
  const mocked = t.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) => {
    assert.equal(new URL(url).origin, 'https://ai.longdaoec.com');
    return realFetch('http://127.0.0.1:' + (server.address() as { port: number }).port + new URL(url).pathname, options);
  });
  try {
    const organizationId = randomUUID(), workspaceId = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Seedance fixture']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Seedance fixture']);
    for (const scenario of ['quote-http-error', 'quote-invalid-parameter', 'invalid-quote', 'invalid-reference', 'unsupported-policy', 'legacy-no-journal', 'stopped-before-submit', 'competing-submission', 'rejected', 'uncertain', 'duration-mismatch', 'cancelled', 'failed']) {
      mode = scenario; quotes = 0; creates = 0; polls = 0;
      const taskId = randomUUID();
      await query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,parameters) VALUES($1,$2,'product-video','running',$3,'{\"videoQuoteJournalVersion\":1}'::jsonb)", [taskId, workspaceId, randomUUID()]);
      if(scenario==='unsupported-policy')await query("UPDATE generation_tasks SET parameters='{\"videoQuoteJournalVersion\":2}'::jsonb WHERE id=$1",[taskId]);
      if(scenario==='legacy-no-journal')await query("UPDATE generation_tasks SET parameters='{}'::jsonb WHERE id=$1",[taskId]);
      let readyToSubmit = false;
      const input = {
        workspaceId, taskId, variantIndex: 1,
        shot: { index: 1, durationSeconds: 5, visual: 'Cup', videoPrompt: 'Cup on a desk', voiceover: 'Cup', sellingPoint: '500ml', factIds: [1] },
        brief: { name: 'Cup', facts: ['500ml'], appearance: 'White cup', prohibitedClaims: '', imageAssetIds: [randomUUID()] },
        config: { configId: randomUUID(), model: 'seedance-2.0-mini', size: '720x1280' as const, durationSeconds: 5,
          baseUrl: 'https://ai.longdaoec.com/v1', apiKey: 'fixture-secret' },
        reference: scenario === 'invalid-reference' ? Buffer.from('not-png') : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=', 'base64'),
        onStage: async (stage: string) => { readyToSubmit = stage === '提交视频镜头'; },
        onProgress: async () => {
          if (scenario === 'competing-submission' && readyToSubmit) {
            readyToSubmit = false;
            const attempt=(await query('SELECT current_attempt_id FROM fission_original_shots WHERE task_id=$1',[taskId]))!.rows[0];
            await startShotSubmission(attempt.current_attempt_id);
            throw new Error('COMPETING_SUBMITTER_ALREADY_STARTED');
          }
          if (scenario === 'stopped-before-submit' && readyToSubmit) {
            readyToSubmit = false;
            throw new Error('TASK_STOPPED');
          }
        },
      };
      await assert.rejects(() => originalShot(input));
      const state = (await query<{job:string|null}>("SELECT provider_job_id AS job FROM fission_original_shots WHERE task_id=$1", [taskId]))!.rows;
      const safe = ['quote-http-error', 'quote-invalid-parameter', 'invalid-quote', 'invalid-reference', 'unsupported-policy', 'stopped-before-submit', 'rejected'].includes(scenario);
      assert.equal(state.length, safe ? 0 : 1, scenario);
      const before = { quotes, creates, polls };
      if (safe) {
        await assert.rejects(() => originalShot(input));
        assert.equal(creates, scenario === 'rejected' ? 2 : 0, scenario);
        assert.equal(quotes, ['invalid-reference','unsupported-policy'].includes(scenario) ? 0 : 2, scenario);
      } else if (scenario === 'uncertain' || scenario === 'competing-submission') {
        assert.equal(state[0].job, null);
        if(scenario==='competing-submission')assert.equal(creates,0,'losing invocation must not submit');
        await assert.rejects(() => originalShot(input), { code: 'VIDEO_SUBMISSION_UNCERTAIN' });
        assert.deepEqual({ quotes, creates, polls }, before);
      } else {
        assert.equal(state[0].job, 'saved-paid-job');
        await assert.rejects(() => originalShot(input), error => error instanceof VideoProviderError &&
          error.code === (scenario === 'cancelled' ? 'VIDEO_PROVIDER_JOB_CANCELLED' : 'VIDEO_PROVIDER_JOB_FAILED'));
        assert.equal(quotes, before.quotes, 'saved provider job never requotes');
        assert.equal(creates, before.creates, 'saved provider job never resubmits');
        assert.equal(polls, before.polls + 1);
      }
      const billing = (await query('SELECT count(*)::int AS count FROM billing_reservations WHERE task_id=$1', [taskId]))!.rows[0];
      assert.equal(billing.count, 0, 'gateway pricing must not create or modify internal compute billing');
      const observations=(await query('SELECT evidence FROM original_video_quote_observations WHERE task_id=$1',[taskId]))!.rows;
      assert.equal(observations.length,['quote-http-error','quote-invalid-parameter','invalid-quote','invalid-reference','unsupported-policy','legacy-no-journal'].includes(scenario)?0:safe?2:1,scenario+' quote retention');
      for(const row of observations) {
        assert.equal(row.evidence.monetaryStatus,'unavailable','amount_usd is not a verified exact-decimal amount contract');
        assert.equal(row.evidence.amount,null);assert.equal(row.evidence.currency,null);
        assert.ok(!JSON.stringify(row.evidence).includes('private-quote-token'));
      }
    }
  } finally {
    mocked.mock.restore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await restoreDatabase();
  }
});
