import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, pageProperties, pageResult, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';

export const PROMPT_KINDS = ['frame-analysis', 'storyboard', 'product-video', 'batch-fission', 'review'] as const;
export const PROMPT_STATUSES = ['active', 'archived'] as const;

const templateFields = `id, workspace_id AS "workspaceId", name, kind, description, status,
  created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"`;
const versionFields = `id, workspace_id AS "workspaceId", template_id AS "templateId", version,
  system_prompt AS "systemPrompt", user_prompt AS "userPrompt", variables, changelog,
  created_by AS "createdBy", created_at AS "createdAt"`;

type ListQuery = { page: number; pageSize: number; kind?: string; status?: string };
type CreateBody = { name: string; kind: string; description?: string; systemPrompt?: string; userPrompt?: string; variables?: unknown[]; changelog?: string };
type UpdateBody = { name?: string; description?: string; status?: string };
type VersionBody = { systemPrompt?: string; userPrompt?: string; variables?: unknown[]; changelog?: string };

function jsonVariables(value: unknown): string {
  return value === undefined || value === null ? '[]' : JSON.stringify(value);
}

export async function registerPromptRoutes(app: FastifyInstance) {
  app.get<{ Querystring: ListQuery }>('/api/v1/prompts', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...pageProperties,
          kind: { type: 'string', enum: [...PROMPT_KINDS] },
          status: { type: 'string', enum: [...PROMPT_STATUSES] },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request);
    const { page = 1, pageSize = 20, kind, status } = request.query;
    const values = [user.workspaceId, kind ?? null, status ?? null];
    const base = `FROM prompt_templates t WHERE t.workspace_id=$1 AND t.deleted_at IS NULL AND ($2::text IS NULL OR t.kind=$2) AND ($3::text IS NULL OR t.status=$3)`;
    const result = await withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const count = await client.query(`SELECT count(*) ${base}`, values);
      const rows = await client.query(`SELECT ${templateFields} ${base} ORDER BY t.updated_at DESC, t.id DESC LIMIT $4 OFFSET $5`, [...values, pageSize, (page - 1) * pageSize]);
      return pageResult(rows.rows, Number(count.rows[0].count), page, pageSize);
    });
    return ok(request, result);
  });

  app.post<{ Body: CreateBody }>('/api/v1/prompts', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'kind'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
          kind: { type: 'string', enum: [...PROMPT_KINDS] },
          description: { type: 'string', maxLength: 500 },
          systemPrompt: { type: 'string', maxLength: 8000 },
          userPrompt: { type: 'string', maxLength: 8000 },
          variables: { type: 'array' },
          changelog: { type: 'string', maxLength: 500 },
        },
      },
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO prompt_templates(workspace_id, name, kind, description, created_by)
         VALUES($1,$2,$3,$4,$5) RETURNING id`,
        [user.workspaceId, body.name.trim(), body.kind, body.description ?? null, user.id],
      );
      const templateId = inserted.rows[0].id;
      const version = await client.query(
        `INSERT INTO prompt_versions(workspace_id, template_id, version, system_prompt, user_prompt, variables, changelog, created_by)
         VALUES($1,$2,1,$3,$4,$5::jsonb,$6,$7) RETURNING ${versionFields}`,
        [user.workspaceId, templateId, body.systemPrompt ?? '', body.userPrompt ?? '', jsonVariables(body.variables), body.changelog ?? null, user.id],
      );
      await audit(client, user.workspaceId, user.id, 'prompt.create', 'prompt_template', templateId, request.requestId);
      const row = await client.query(`SELECT ${templateFields} FROM prompt_templates WHERE id=$1`, [templateId]);
      return { ...row.rows[0], latestVersion: version.rows[0] };
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.get<{ Params: { id: string } }>('/api/v1/prompts/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request);
    const result = await query(`SELECT ${templateFields} FROM prompt_templates WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL`, [request.params.id, user.workspaceId]);
    if (!result?.rows[0]) throw new HttpError(404, 'PROMPT_NOT_FOUND');
    const versions = await query(`SELECT ${versionFields} FROM prompt_versions WHERE template_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY version DESC`, [request.params.id, user.workspaceId]);
    return ok(request, { ...result.rows[0], versions: versions?.rows ?? [] });
  });

  app.patch<{ Params: { id: string }; Body: UpdateBody }>('/api/v1/prompts/:id', {
    schema: {
      params: idParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
          description: { type: 'string', maxLength: 500 },
          status: { type: 'string', enum: [...PROMPT_STATUSES] },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const updated = await client.query(
        `UPDATE prompt_templates
            SET name=COALESCE($3,name), description=COALESCE($4,description), status=COALESCE($5,status), updated_at=now()
          WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL
          RETURNING ${templateFields}`,
        [request.params.id, user.workspaceId, body.name?.trim() ?? null, body.description ?? null, body.status ?? null],
      );
      if (!updated.rowCount) throw new HttpError(404, 'PROMPT_NOT_FOUND');
      await audit(client, user.workspaceId, user.id, 'prompt.update', 'prompt_template', request.params.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, outcome);
  });

  app.post<{ Params: { id: string }; Body: VersionBody }>('/api/v1/prompts/:id/versions', {
    schema: {
      params: idParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          systemPrompt: { type: 'string', maxLength: 8000 },
          userPrompt: { type: 'string', maxLength: 8000 },
          variables: { type: 'array' },
          changelog: { type: 'string', maxLength: 500 },
        },
      },
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const template = await client.query(`SELECT id FROM prompt_templates WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL FOR UPDATE`, [request.params.id, user.workspaceId]);
      if (!template.rowCount) throw new HttpError(404, 'PROMPT_NOT_FOUND');
      const next = await client.query(`SELECT coalesce(max(version),0)+1 AS next FROM prompt_versions WHERE template_id=$1 AND workspace_id=$2`, [request.params.id, user.workspaceId]);
      const version = Number(next.rows[0].next);
      const inserted = await client.query(
        `INSERT INTO prompt_versions(workspace_id, template_id, version, system_prompt, user_prompt, variables, changelog, created_by)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING ${versionFields}`,
        [user.workspaceId, request.params.id, version, body.systemPrompt ?? '', body.userPrompt ?? '', jsonVariables(body.variables), body.changelog ?? null, user.id],
      );
      await audit(client, user.workspaceId, user.id, 'prompt.version', 'prompt_version', inserted.rows[0].id, request.requestId);
      return inserted.rows[0];
    });
    reply.code(201);
    return ok(request, outcome);
  });

  app.delete<{ Params: { id: string } }>('/api/v1/prompts/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const result = await withTransaction(async (client) => {
      const deleted = await client.query(`UPDATE prompt_templates SET deleted_at=now(), updated_at=now() WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL RETURNING id`, [request.params.id, user.workspaceId]);
      if (!deleted.rowCount) throw new HttpError(404, 'PROMPT_NOT_FOUND');
      await client.query(`UPDATE prompt_versions SET deleted_at=now() WHERE template_id=$1 AND workspace_id=$2 AND deleted_at IS NULL`, [request.params.id, user.workspaceId]);
      await audit(client, user.workspaceId, user.id, 'prompt.delete', 'prompt_template', request.params.id, request.requestId);
      return { deleted: true, id: request.params.id };
    });
    return ok(request, result);
  });
}


export function isPromptKind(value: string): boolean {
  return (PROMPT_KINDS as readonly string[]).includes(value);
}

export function isPromptStatus(value: string): boolean {
  return (PROMPT_STATUSES as readonly string[]).includes(value);
}
