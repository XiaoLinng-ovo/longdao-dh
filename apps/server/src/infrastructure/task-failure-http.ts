import type { FastifyInstance } from 'fastify';
import { recordTaskFailure } from './task-failure-logs.js';
import { getSessionUser } from './session.js';

export function registerTaskFailureHttpLogging(app: FastifyInstance) {
  app.addHook('onError', async (request, _reply, error) => {
    const route = request.routeOptions.url;
    if (!route || !/^\/api\/v1\/(generation-tasks|fission-batches|fission-pipeline|video-downloads|buyin-collections|workflows)(\/|$)/.test(route)) return;
    // Authentication and schema errors are not task execution failures.
    if (error.validation || error.statusCode && [401, 403, 404].includes(error.statusCode)) return;
    const params = (request.params ?? {}) as Record<string, unknown>;
    const taskId = [params.taskId, params.jobId, params.id].find((value): value is string => typeof value === 'string');
    const user = await getSessionUser(request).catch(() => null);
    await recordTaskFailure({
      source: 'http:task-command', taskId: taskId ?? request.requestId ?? request.id,
      workspaceId: user?.workspaceId ?? undefined, error,
      details: { requestId: request.requestId, route, method: request.method, statusCode: error.statusCode ?? 500 },
    });
  });
}
