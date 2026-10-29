import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import { closeDatabase, query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { closeRedis } from '../apps/server/src/infrastructure/redis.ts';
import { closeQueues, getQueue } from '../apps/server/src/infrastructure/jobs/queues.ts';
import { enqueueGenerationTask, generationJobId } from '../apps/server/src/infrastructure/jobs/generation.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { registerGenerationTaskRoutes } from '../apps/server/src/modules/generation-tasks.ts';

after(async () => {
  await closeQueues();
  await closeRedis();
  await closeDatabase();
});

test('enqueue refreshes terminal jobs and preserves active, waiting and delayed jobs', {
  skip: !process.env.REDIS_URL,
}, async () => {
  const queue = getQueue('generation')!;
  const originalGetJob = queue.getJob;
  const originalAdd = queue.add;
  const task = { id: randomUUID(), workspaceId: randomUUID(), type: 'frame-analysis', retryCount: 2,
    provider: 'openai-compatible', model: 'latest-model', promptVersion: 'latest-prompt' };
  try {
    for (const state of ['completed', 'failed', 'active', 'waiting', 'delayed']) {
      let removed = false;
      (queue as any).getJob = async (id: string) => {
        assert.equal(id, generationJobId(task.id, 2));
        return { getState: async () => state, remove: async () => { removed = true; } };
      };
      (queue as any).add = async (name: string, data: unknown, options: { jobId: string }) => {
        assert.equal(name, 'generation');
        assert.equal(options.jobId, generationJobId(task.id, 2));
        assert.deepEqual(data, { taskId: task.id, workspaceId: task.workspaceId, jobType: task.type,
          provider: task.provider, model: task.model, promptVersion: task.promptVersion });
      };
      await enqueueGenerationTask(task);
      assert.equal(removed, state === 'completed' || state === 'failed', state);
    }
  } finally {
    queue.getJob = originalGetJob;
    queue.add = originalAdd;
  }
});

test('manual retry submits updated settings once and resets progress and execution time', {
  skip: !process.env.REDIS_URL || !process.env.DATABASE_URL, timeout: 30_000,
}, async () => {
  const organizationId = randomUUID(), workspaceId = randomUUID(), userId = randomUUID(), taskId = randomUUID();
  const queue = getQueue('generation')!;
  const originalAdd = queue.add;
  const originalGetJob = queue.getJob;
  const submissions: any[] = [];
  const app = Fastify();
  await registerGenerationTaskRoutes(app);
  try {
    await withTransaction(async c => {
      await c.query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Retry regression']);
      await c.query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Retry regression']);
      await c.query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId + '@verification.invalid', 'Retry regression']);
      await c.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [userId, workspaceId, 'platform_admin']);
      await c.query("INSERT INTO generation_tasks(id,workspace_id,task_type,status,idempotency_key,progress,started_at,provider,model) VALUES($1,$2,'frame-analysis','failed',$3,30,now(),'openai-compatible','old-model')", [taskId, workspaceId, randomUUID()]);
    });
    (queue as any).getJob = async () => undefined;
    (queue as any).add = async (_name: string, data: unknown, options: unknown) => {
      submissions.push({ data, options });
    };
    const session = await createSession(userId, workspaceId);
    const retry = () => app.inject({ method: 'POST', url: '/api/v1/generation-tasks/' + taskId + '/retry',
      headers: { authorization: 'Bearer ' + session.token }, payload: { model: 'latest-model', promptVersion: 'latest-prompt' } });
    const response = await retry();
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().data.status, 'queued');
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0], {
      data: { taskId, workspaceId, jobType: 'frame-analysis', provider: 'openai-compatible', model: 'latest-model', promptVersion: 'latest-prompt' },
      options: { jobId: generationJobId(taskId, 1) },
    });
    const saved = (await query('SELECT progress, started_at, retry_count FROM generation_tasks WHERE id=$1', [taskId]))!.rows[0];
    assert.equal(saved.progress, 0);
    assert.equal(saved.started_at, null);
    assert.equal(saved.retry_count, 1);
    const repeated = await retry();
    assert.equal(repeated.statusCode, 200, repeated.body);
    assert.equal(submissions.length, 1);
  } finally {
    queue.add = originalAdd;
    queue.getJob = originalGetJob;
    await app.close();
    await withTransaction(async c => {
      await c.query('DELETE FROM generation_task_events WHERE task_id=$1', [taskId]);
      for (const table of ['outbox_events', 'audit_logs', 'generation_tasks', 'sessions', 'memberships']) {
        await c.query('DELETE FROM ' + table + ' WHERE workspace_id=$1', [workspaceId]);
      }
      await c.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
      await c.query('DELETE FROM users WHERE id=$1', [userId]);
      await c.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
    });
  }
});
