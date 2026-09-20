import type { PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import {
  HttpError,
  workspaceUser,
  writerRoles,
  uuidSchema,
  idParams,
  pageProperties,
  pageResult,
  audit,
} from '../infrastructure/http.js';
import { ok } from '../types.js';

const workflowFields = `id, workspace_id AS "workspaceId", type, status,
  current_step_id AS "currentStepId", product_id AS "productId",
  video_id AS "videoId", campaign_id AS "campaignId", created_by AS "createdBy",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

const workflowStepFields = `id, workflow_id AS "workflowId", step_order AS "stepOrder",
  step_type AS "stepType", status, input_refs AS "inputRefs", output_refs AS "outputRefs",
  error_code AS "errorCode", error_message AS "errorMessage", started_at AS "startedAt",
  completed_at AS "completedAt", created_at AS "createdAt", updated_at AS "updatedAt"`;

type WorkflowRecord = {
  id: string;
  workspaceId: string;
  type: string;
  status: 'draft' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  currentStepId: string | null;
  productId: string | null;
  videoId: string | null;
  campaignId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

type WorkflowStepRecord = {
  id: string;
  workflowId: string;
  stepOrder: number;
  stepType: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';
  inputRefs: Record<string, unknown>;
  outputRefs: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type CreateWorkflowBody = {
  type: string;
  productId?: string;
  videoId?: string;
  campaignId?: string;
  steps?: Array<{
    stepType: string;
    inputRefs?: Record<string, unknown>;
    outputRefs?: Record<string, unknown>;
  }>;
};

type WorkflowListQuery = { page?: number; pageSize?: number; type?: string; status?: string };
type CompleteStepBody = { outputRefs?: Record<string, unknown> };
type FailStepBody = { errorCode?: string; errorMessage?: string };

const workflowStepSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['stepType'],
  properties: {
    stepType: { type: 'string', minLength: 1, maxLength: 120 },
    inputRefs: { type: 'object' },
    outputRefs: { type: 'object' },
  },
};

const createWorkflowSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['type'],
  properties: {
    type: { type: 'string', minLength: 1, maxLength: 120 },
    productId: uuidSchema,
    videoId: uuidSchema,
    campaignId: uuidSchema,
    steps: { type: 'array', minItems: 1, maxItems: 50, items: workflowStepSchema },
  },
};

const completeStepSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    outputRefs: { type: 'object' },
  },
};

const failStepSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['errorCode'],
  properties: {
    errorCode: { type: 'string', minLength: 1, maxLength: 80 },
    errorMessage: { type: 'string', maxLength: 500 },
  },
};

function defaultStepsForType(type: string): Array<{ stepType: string; inputRefs?: Record<string, unknown>; outputRefs?: Record<string, unknown> }> {
  const corePipeline = ['product', 'video', 'fission', 'adflow'];
  const known: Record<string, string[]> = {
    'core-pipeline': corePipeline,
    'batch-fission': corePipeline,
    'campaign-review': [...corePipeline, 'analysis'],
    product: ['product'],
    video: ['video'],
    fission: ['fission'],
    adflow: ['adflow'],
    analysis: ['analysis'],
  };
  const steps = known[type.trim()] ?? (corePipeline.includes(type.trim()) ? [type.trim()] : corePipeline);
  return steps.map((stepType) => ({ stepType }));
}

async function loadWorkflowWithSteps(client: PoolClient, workspaceId: string, workflowId: string) {
  const workflow = await client.query<WorkflowRecord>(
    `SELECT ${workflowFields} FROM workflows WHERE id = $1 AND workspace_id = $2`,
    [workflowId, workspaceId],
  );
  const current = workflow.rows[0];
  if (!current) throw new HttpError(404, 'WORKFLOW_NOT_FOUND');
  const steps = await client.query<WorkflowStepRecord>(
    `SELECT ${workflowStepFields} FROM workflow_steps WHERE workflow_id = $1 ORDER BY step_order ASC`,
    [workflowId],
  );
  return { ...current, steps: steps.rows };
}

async function advanceWorkflowCore(
  client: PoolClient,
  workspaceId: string,
  workflow: WorkflowRecord,
  completedStepOrder: number,
) {
  const next = await client.query<WorkflowStepRecord>(
    `SELECT ${workflowStepFields} FROM workflow_steps
      WHERE workflow_id = $1 AND step_order > $2 AND status = 'pending'
      ORDER BY step_order ASC LIMIT 1 FOR UPDATE`,
    [workflow.id, completedStepOrder],
  );

  if (next.rows[0]) {
    await client.query(
      `UPDATE workflows SET status = 'running', current_step_id = $2, updated_at = now()
        WHERE id = $1 AND workspace_id = $3`,
      [workflow.id, next.rows[0].id, workspaceId],
    );
    await client.query(
      `UPDATE workflow_steps SET status = 'running', started_at = now(), updated_at = now()
        WHERE id = $1 AND workflow_id = $2`,
      [next.rows[0].id, workflow.id],
    );
  } else {
    await client.query(
      `UPDATE workflows SET status = 'succeeded',
        current_step_id = (SELECT id FROM workflow_steps WHERE workflow_id = $1 ORDER BY step_order DESC LIMIT 1),
        updated_at = now()
        WHERE id = $1 AND workspace_id = $2`,
      [workflow.id, workspaceId],
    );
  }

  return loadWorkflowWithSteps(client, workspaceId, workflow.id);
}

async function advanceWorkflow(
  client: PoolClient,
  user: { id: string; workspaceId: string },
  workflow: WorkflowRecord,
  completedStepOrder: number,
  requestId: string,
  action: string,
) {
  const result = await advanceWorkflowCore(client, user.workspaceId, workflow, completedStepOrder);
  await audit(client, user.workspaceId, user.id, action, 'workflow', workflow.id, requestId);
  return result;
}

export async function completeWorkflowStepForRef(
  client: PoolClient,
  opts: {
    workspaceId: string;
    stepType: string;
    productId?: string | null;
    videoId?: string | null;
    campaignId?: string | null;
    outputRefs?: Record<string, unknown>;
  },
): Promise<boolean> {
  const found = await client.query<WorkflowRecord & { stepId: string; stepOrder: number }>(
    `SELECT w.*, s.id AS "stepId", s.step_order AS "stepOrder"
       FROM workflows w
       JOIN workflow_steps s ON s.workflow_id = w.id
      WHERE w.workspace_id = $1
        AND w.status = 'running'
        AND s.status = 'running'
        AND s.step_type = $2
        AND ($3::uuid IS NULL OR w.product_id = $3)
        AND ($4::uuid IS NULL OR w.video_id = $4)
        AND ($5::uuid IS NULL OR w.campaign_id = $5)
      ORDER BY w.created_at DESC
      LIMIT 1
      FOR UPDATE OF w, s`,
    [opts.workspaceId, opts.stepType, opts.productId ?? null, opts.videoId ?? null, opts.campaignId ?? null],
  );

  const match = found.rows[0];
  if (!match) return false;

  await client.query(
    `UPDATE workflow_steps
        SET status = 'succeeded', output_refs = $3::jsonb, completed_at = now(), updated_at = now()
      WHERE id = $1 AND workflow_id = $2`,
    [match.stepId, match.id, JSON.stringify(opts.outputRefs ?? {})],
  );

  await advanceWorkflowCore(client, opts.workspaceId, match, match.stepOrder);
  return true;
}

async function lockWorkflowStep(client: PoolClient, workspaceId: string, stepId: string) {
  const result = await client.query<WorkflowStepRecord>(
    `SELECT ${workflowStepFields}
       FROM workflow_steps s
       JOIN workflows w ON w.id = s.workflow_id AND w.workspace_id = $1
      WHERE s.id = $2
      FOR UPDATE OF s, w`,
    [workspaceId, stepId],
  );
  return result.rows[0];
}

export async function registerWorkflowRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateWorkflowBody }>('/api/v1/workflows', { schema: { body: createWorkflowSchema } }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;

    const outcome = await withTransaction(async (client) => {
      if (body.productId) {
        const product = await client.query(
          `SELECT 1 FROM products WHERE workspace_id = $1 AND id = $2 FOR SHARE`,
          [user.workspaceId, body.productId],
        );
        if (!product.rowCount) throw new HttpError(404, 'PRODUCT_NOT_FOUND');
      }
      if (body.videoId) {
        const video = await client.query(
          `SELECT 1 FROM video_materials WHERE workspace_id = $1 AND id = $2 FOR SHARE`,
          [user.workspaceId, body.videoId],
        );
        if (!video.rowCount) throw new HttpError(404, 'VIDEO_NOT_FOUND');
      }
      if (body.campaignId) {
        const campaign = await client.query(
          `SELECT 1 FROM campaigns WHERE workspace_id = $1 AND id = $2 FOR SHARE`,
          [user.workspaceId, body.campaignId],
        );
        if (!campaign.rowCount) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND');
      }

      const inserted = await client.query<WorkflowRecord>(
        `INSERT INTO workflows (workspace_id, type, product_id, video_id, campaign_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${workflowFields}`,
        [user.workspaceId, body.type.trim(), body.productId ?? null, body.videoId ?? null, body.campaignId ?? null, user.id],
      );
      const workflow = inserted.rows[0];

      const steps = body.steps ?? defaultStepsForType(body.type);
      const stepIds: string[] = [];
      for (const [index, step] of steps.entries()) {
        const result = await client.query<WorkflowStepRecord>(
          `INSERT INTO workflow_steps
             (workflow_id, step_order, step_type, input_refs, output_refs)
           VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
           RETURNING ${workflowStepFields}`,
          [workflow.id, index + 1, step.stepType.trim(), JSON.stringify(step.inputRefs ?? {}), JSON.stringify(step.outputRefs ?? {})],
        );
        stepIds.push(result.rows[0].id);
      }

      await client.query(
        `UPDATE workflows SET current_step_id = $2, updated_at = now()
          WHERE id = $1 AND workspace_id = $3`,
        [workflow.id, stepIds[0], user.workspaceId],
      );
      await audit(client, user.workspaceId, user.id, 'workflow.create', 'workflow', workflow.id, request.requestId);
      return loadWorkflowWithSteps(client, user.workspaceId, workflow.id);
    });

    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Querystring: WorkflowListQuery }>('/api/v1/workflows', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...pageProperties,
          type: { type: 'string', minLength: 1, maxLength: 120 },
          status: { type: 'string', enum: ['draft', 'running', 'succeeded', 'failed', 'cancelled'] },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const page = Number(request.query.page ?? 1);
    const pageSize = Number(request.query.pageSize ?? 20);
    const { type, status } = request.query;

    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const values = [user.workspaceId, type ?? null, status ?? null];
      const where = `FROM workflows WHERE workspace_id = $1
        AND ($2::text IS NULL OR type = $2)
        AND ($3::text IS NULL OR status = $3)`;
      const count = await client.query(`SELECT count(*) ${where}`, values);
      const rows = await client.query<WorkflowRecord>(
        `SELECT ${workflowFields} ${where} ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5`,
        [...values, pageSize, (page - 1) * pageSize],
      );
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/workflows/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query<WorkflowRecord>(
      `SELECT ${workflowFields} FROM workflows WHERE id = $1 AND workspace_id = $2`,
      [request.params.id, user.workspaceId],
    );
    const workflow = result?.rows[0];
    if (!workflow) throw new HttpError(404, 'WORKFLOW_NOT_FOUND');
    const steps = await query<WorkflowStepRecord>(
      `SELECT ${workflowStepFields} FROM workflow_steps WHERE workflow_id = $1 ORDER BY step_order ASC`,
      [workflow.id],
    );
    return ok(request, { ...workflow, steps: steps?.rows ?? [] });
  });

  app.post<{ Params: { id: string } }>('/api/v1/workflows/:id/start', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const workflowId = request.params.id;
    const outcome = await withTransaction(async (client) => {
      const found = await client.query<WorkflowRecord>(
        `SELECT ${workflowFields} FROM workflows WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
        [workflowId, user.workspaceId],
      );
      const workflow = found.rows[0];
      if (!workflow) throw new HttpError(404, 'WORKFLOW_NOT_FOUND');
      if (workflow.status !== 'draft') throw new HttpError(409, 'INVALID_TRANSITION', 'Only draft workflows can start');

      const first = await client.query<WorkflowStepRecord>(
        `SELECT ${workflowStepFields} FROM workflow_steps
          WHERE workflow_id = $1 AND status = 'pending'
          ORDER BY step_order ASC LIMIT 1 FOR UPDATE`,
        [workflowId],
      );
      if (!first.rows[0]) throw new HttpError(409, 'WORKFLOW_HAS_NO_PENDING_STEPS');

      await client.query(
        `UPDATE workflows SET status = 'running', current_step_id = $2, updated_at = now()
          WHERE id = $1 AND workspace_id = $3`,
        [workflow.id, first.rows[0].id, user.workspaceId],
      );
      await client.query(
        `UPDATE workflow_steps SET status = 'running', started_at = now(), updated_at = now()
          WHERE id = $1 AND workflow_id = $2`,
        [first.rows[0].id, workflow.id],
      );
      await audit(client, user.workspaceId, user.id, 'workflow.start', 'workflow', workflow.id, request.requestId);
      return loadWorkflowWithSteps(client, user.workspaceId, workflow.id);
    });
    return ok(request, outcome);
  });

  app.post<{ Params: { id: string }; Body: CompleteStepBody }>(
    '/api/v1/workflow-steps/:id/complete',
    { schema: { params: idParams, body: completeStepSchema } },
    async (request) => {
      const user = await workspaceUser(request, writerRoles);
      const body = request.body ?? {};
      const outcome = await withTransaction(async (client) => {
        const step = await lockWorkflowStep(client, user.workspaceId, request.params.id);
        if (!step) throw new HttpError(404, 'WORKFLOW_STEP_NOT_FOUND');
        if (step.status !== 'running') throw new HttpError(409, 'INVALID_TRANSITION', 'Only running steps can complete');

        await client.query(
          `UPDATE workflow_steps
             SET status = 'succeeded', output_refs = $3::jsonb, completed_at = now(), updated_at = now()
           WHERE id = $1 AND workflow_id = $2`,
          [step.id, step.workflowId, JSON.stringify(body.outputRefs ?? {})],
        );
        const workflow = await client.query<WorkflowRecord>(
          `SELECT ${workflowFields} FROM workflows WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
          [step.workflowId, user.workspaceId],
        );
        return advanceWorkflow(client, user, workflow.rows[0]!, step.stepOrder, request.requestId, 'workflow_step.complete');
      });
      return ok(request, outcome);
    },
  );

  app.post<{ Params: { id: string }; Body: FailStepBody }>(
    '/api/v1/workflow-steps/:id/fail',
    { schema: { params: idParams, body: failStepSchema } },
    async (request) => {
      const user = await workspaceUser(request, writerRoles);
      const body = request.body;
      const outcome = await withTransaction(async (client) => {
        const step = await lockWorkflowStep(client, user.workspaceId, request.params.id);
        if (!step) throw new HttpError(404, 'WORKFLOW_STEP_NOT_FOUND');
        if (step.status !== 'running') throw new HttpError(409, 'INVALID_TRANSITION', 'Only running steps can fail');

        await client.query(
          `UPDATE workflow_steps
             SET status = 'failed', error_code = $3, error_message = $4,
                 completed_at = now(), updated_at = now()
           WHERE id = $1 AND workflow_id = $2`,
          [step.id, step.workflowId, body.errorCode, body.errorMessage ?? null],
        );
        await client.query(
          `UPDATE workflows SET status = 'failed', updated_at = now()
            WHERE id = $1 AND workspace_id = $2`,
          [step.workflowId, user.workspaceId],
        );
        await audit(client, user.workspaceId, user.id, 'workflow_step.fail', 'workflow', step.workflowId, request.requestId);
        return loadWorkflowWithSteps(client, user.workspaceId, step.workflowId);
      });
      return ok(request, outcome);
    },
  );

  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/api/v1/workflow-steps/:id/skip',
    { schema: { params: idParams, body: { type: 'object', additionalProperties: false, properties: {} } } },
    async (request) => {
      const user = await workspaceUser(request, writerRoles);
      const outcome = await withTransaction(async (client) => {
        const step = await lockWorkflowStep(client, user.workspaceId, request.params.id);
        if (!step) throw new HttpError(404, 'WORKFLOW_STEP_NOT_FOUND');
        if (step.status !== 'running') throw new HttpError(409, 'INVALID_TRANSITION', 'Only running steps can skip');

        await client.query(
          `UPDATE workflow_steps
             SET status = 'skipped', completed_at = now(), updated_at = now()
           WHERE id = $1 AND workflow_id = $2`,
          [step.id, step.workflowId],
        );
        const workflow = await client.query<WorkflowRecord>(
          `SELECT ${workflowFields} FROM workflows WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
          [step.workflowId, user.workspaceId],
        );
        return advanceWorkflow(client, user, workflow.rows[0]!, step.stepOrder, request.requestId, 'workflow_step.skip');
      });
      return ok(request, outcome);
    },
  );
}

