import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { referenceRolloutSelected } from './reference-analysis-rollout.js';
import { qualityDispatchLock, readQualityDispatchControl } from '../infrastructure/quality-resilience-dispatch.js';

export async function readQualityResilienceRollout(workspaceId: string, client?: PoolClient) {
  const execute = client ? client.query.bind(client) : query;
  const row = (await execute<{ enabled: boolean; percentage: number; revision: number }>(
    'SELECT enabled,percentage,revision FROM quality_resilience_rollouts WHERE workspace_id=$1', [workspaceId]))?.rows[0];
  return row ?? { enabled: false, percentage: 0, revision: 0 };
}

export async function selectQualityResilience(workspaceId: string, identity: string | undefined, client?: PoolClient) {
  if (!identity) return undefined;
  const rollout = await readQualityResilienceRollout(workspaceId, client);
  return rollout.enabled && referenceRolloutSelected(workspaceId, 'quality-resilience:' + identity, rollout.percentage) ? rollout.revision : undefined;
}

export async function registerQualityResilienceRoutes(app: FastifyInstance) {
  const endpoint = '/api/v1/fission-pipeline/quality-resilience';
  app.get(endpoint, async request => {
    const user = await workspaceUser(request);
    return ok(request, { rollout: await readQualityResilienceRollout(user.workspaceId), dispatch: await readQualityDispatchControl(user.workspaceId), canEdit: user.role === 'platform_admin',
      qualityResilienceVersion: 2, optionalDimensions: ['pace'], automaticVideoRegenerations: 0 });
  });
  app.put<{ Body: { enabled: boolean; percentage: number; expectedRevision: number } }>(endpoint + '/rollout', {
    preValidation: async request => {
      if (request.body && Object.keys(request.body).some(key => !['enabled', 'percentage', 'expectedRevision'].includes(key)))
        throw new HttpError(400, 'QUALITY_RESILIENCE_ROLLOUT_INVALID');
    },
    schema: { body: { type: 'object', additionalProperties: false, required: ['enabled', 'percentage', 'expectedRevision'], properties: {
      enabled: { type: 'boolean' }, percentage: { type: 'integer', minimum: 0, maximum: 100 }, expectedRevision: { type: 'integer', minimum: 0 } } } },
  }, async request => {
    const user = await workspaceUser(request, ['platform_admin']);
    return ok(request, await withTransaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['quality-resilience:' + user.workspaceId]);
      const previous = await readQualityResilienceRollout(user.workspaceId, client);
      if (previous.revision !== request.body.expectedRevision) throw new HttpError(409, 'QUALITY_RESILIENCE_ROLLOUT_CHANGED');
      await client.query('INSERT INTO quality_resilience_rollouts(workspace_id,enabled,percentage,updated_by) VALUES($1,$2,$3,$4) ' +
        'ON CONFLICT(workspace_id) DO UPDATE SET enabled=EXCLUDED.enabled,percentage=EXCLUDED.percentage,updated_by=EXCLUDED.updated_by,' +
        'revision=quality_resilience_rollouts.revision+1,updated_at=now()', [user.workspaceId, request.body.enabled, request.body.percentage, user.id]);
      await audit(client, user.workspaceId, user.id, 'quality.resilience.rollout.update', 'workspace', user.workspaceId, request.requestId);
      return readQualityResilienceRollout(user.workspaceId, client);
    }));
  });
  app.put<{ Body: { paused: boolean; expectedRevision: number } }>(endpoint + '/dispatch', {
    preValidation: async request => {
      if (request.body && Object.keys(request.body).some(key => !['paused', 'expectedRevision'].includes(key)))
        throw new HttpError(400, 'QUALITY_RESILIENCE_DISPATCH_INVALID');
    },
    schema: { body: { type: 'object', additionalProperties: false, required: ['paused', 'expectedRevision'], properties: {
      paused: { type: 'boolean' }, expectedRevision: { type: 'integer', minimum: 0 } } } },
  }, async request => {
    const user = await workspaceUser(request, ['platform_admin']);
    return ok(request, await withTransaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [qualityDispatchLock(user.workspaceId)]);
      const previous = await readQualityDispatchControl(user.workspaceId, client);
      if (previous.revision !== request.body.expectedRevision) throw new HttpError(409, 'QUALITY_RESILIENCE_DISPATCH_CHANGED');
      await client.query('INSERT INTO quality_resilience_dispatch_controls(workspace_id,paused,updated_by) VALUES($1,$2,$3) ' +
        'ON CONFLICT(workspace_id) DO UPDATE SET paused=EXCLUDED.paused,updated_by=EXCLUDED.updated_by,' +
        'revision=quality_resilience_dispatch_controls.revision+1,updated_at=now()', [user.workspaceId, request.body.paused, user.id]);
      await audit(client, user.workspaceId, user.id, 'quality.resilience.dispatch.update', 'workspace', user.workspaceId, request.requestId);
      return readQualityDispatchControl(user.workspaceId, client);
    }));
  });
}
