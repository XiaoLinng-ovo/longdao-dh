import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';

export type AiModelProvider = 'openai-compatible';

const fields = `id, workspace_id AS "workspaceId", name, provider, base_url AS "baseUrl",
  model, enabled, is_default AS "isDefault",
  created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"`;

type ConfigRow = {
  id: string;
  workspaceId: string;
  name: string;
  provider: AiModelProvider;
  baseUrl: string;
  apiKey: string | null;
  model: string | null;
  enabled: boolean;
  isDefault: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

type CreateBody = {
  name: string;
  baseUrl: string;
  apiKey?: string;
  model?: string;
  enabled?: boolean;
  isDefault?: boolean;
};

type UpdateBody = Partial<CreateBody>;

type TestModelsBody = {
  baseUrl: string;
  apiKey: string;
};

function maskApiKey(key: string | null | undefined): { hasApiKey: boolean; apiKeyMasked: string } {
  if (!key) return { hasApiKey: false, apiKeyMasked: '' };
  if (key.length <= 8) return { hasApiKey: true, apiKeyMasked: '****' };
  return { hasApiKey: true, apiKeyMasked: `${key.slice(0, 4)}****${key.slice(-4)}` };
}

function toConfig(row: ConfigRow) {
  const { apiKey, ...rest } = row;
  return { ...rest, ...maskApiKey(apiKey) };
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function modelsEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  return /\/v1$/.test(base) ? `${base}/models` : `${base}/v1/models`;
}

export async function fetchOpenAiModels(baseUrl: string, apiKey: string) {
  const url = modelsEndpoint(baseUrl);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new HttpError(502, 'AI_MODEL_FETCH_FAILED', `无法连接模型服务：${message}`);
  }
  const text = await response.text();
  let json: { data?: unknown; error?: { message?: string } };
  try {
    json = JSON.parse(text) as { data?: unknown; error?: { message?: string } };
  } catch {
    json = { data: undefined, error: undefined };
  }
  if (!response.ok) {
    const detail = json.error?.message ?? text.slice(0, 200);
    throw new HttpError(502, 'AI_MODEL_FETCH_FAILED', `拉取模型列表失败 (HTTP ${response.status})：${detail}`);
  }
  const data = Array.isArray(json.data) ? json.data : [];
  return data
    .map((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id : '';
      return {
        id,
        ownedBy: typeof record.owned_by === 'string' ? record.owned_by : null,
        created: typeof record.created === 'number' ? record.created : null,
      };
    })
    .filter((item) => item.id.length > 0);
}

async function setDefault(client: { query: typeof query }, workspaceId: string, configId?: string) {
  await client.query(
    `UPDATE ai_model_configs SET is_default=false, updated_at=now()
      WHERE workspace_id=$1 AND deleted_at IS NULL AND id IS DISTINCT FROM $2`,
    [workspaceId, configId ?? null],
  );
}

export async function registerAiModelRoutes(app: FastifyInstance) {
  app.get('/api/v1/ai-model-configs', async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const result = await query<ConfigRow>(
      `SELECT ${fields}, api_key AS "apiKey" FROM ai_model_configs
        WHERE workspace_id=$1 AND deleted_at IS NULL
        ORDER BY is_default DESC, updated_at DESC, created_at DESC`,
      [user.workspaceId],
    );
    return ok(request, { items: (result?.rows ?? []).map(toConfig) });
  });

  app.post<{ Body: CreateBody }>('/api/v1/ai-model-configs', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'baseUrl'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
          baseUrl: { type: 'string', minLength: 1, maxLength: 500 },
          apiKey: { type: 'string', maxLength: 500 },
          model: { type: 'string', maxLength: 200 },
          enabled: { type: 'boolean' },
          isDefault: { type: 'boolean' },
        },
      },
    },
  }, async (request, reply) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const name = body.name.trim();
    const baseUrl = normalizeBaseUrl(body.baseUrl);
    if (!baseUrl) throw new HttpError(400, 'BASE_URL_REQUIRED');

    const outcome = await withTransaction(async (client) => {
      if (body.isDefault) await setDefault(client, user.workspaceId);
      const inserted = await client.query<ConfigRow>(
        `INSERT INTO ai_model_configs(workspace_id, name, provider, base_url, api_key, model, enabled, is_default, created_by)
         VALUES($1,$2,'openai-compatible',$3,$4,$5,$6,$7,$8)
         RETURNING ${fields}, api_key AS "apiKey"`,
        [user.workspaceId, name, baseUrl, body.apiKey?.trim() || null, body.model?.trim() || null,
         body.enabled ?? true, body.isDefault ?? false, user.id],
      );
      await audit(client, user.workspaceId, user.id, 'ai_model_config.create', 'ai_model_config', inserted.rows[0].id, request.requestId);
      return inserted.rows[0];
    });
    reply.code(201);
    return ok(request, toConfig(outcome));
  });

  app.patch<{ Params: { id: string }; Body: UpdateBody }>('/api/v1/ai-model-configs/:id', {
    schema: { params: idParams, body: {
      type: 'object', additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        baseUrl: { type: 'string', minLength: 1, maxLength: 500 },
        apiKey: { type: 'string', maxLength: 500 },
        model: { type: 'string', maxLength: 200 },
        enabled: { type: 'boolean' },
        isDefault: { type: 'boolean' },
      },
    } },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const current = await client.query<{ id: string }>(
        'SELECT id FROM ai_model_configs WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL FOR UPDATE',
        [request.params.id, user.workspaceId],
      );
      if (!current.rowCount) throw new HttpError(404, 'AI_MODEL_CONFIG_NOT_FOUND');
      if (body.isDefault) await setDefault(client, user.workspaceId, current.rows[0].id);
      const updated = await client.query<ConfigRow>(
        `UPDATE ai_model_configs SET
           name=COALESCE($3,name),
           base_url=COALESCE($4,base_url),
           api_key=CASE WHEN $5::text IS NULL THEN api_key ELSE $5 END,
           model=CASE WHEN $6::text IS NULL THEN model ELSE $6 END,
           enabled=COALESCE($7,enabled),
           is_default=CASE WHEN $8::boolean IS NULL THEN is_default ELSE $8 END,
           updated_at=now()
         WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL
         RETURNING ${fields}, api_key AS "apiKey"`,
        [request.params.id, user.workspaceId,
         body.name?.trim() ?? null,
         body.baseUrl ? normalizeBaseUrl(body.baseUrl) : null,
         body.apiKey !== undefined ? (body.apiKey.trim() || null) : null,
         body.model !== undefined ? (body.model.trim() || null) : null,
         body.enabled ?? null,
         body.isDefault ?? null],
      );
      await audit(client, user.workspaceId, user.id, 'ai_model_config.update', 'ai_model_config', request.params.id, request.requestId);
      return updated.rows[0];
    });
    return ok(request, toConfig(outcome));
  });

  app.delete<{ Params: { id: string } }>('/api/v1/ai-model-configs/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const outcome = await withTransaction(async (client) => {
      const deleted = await client.query(
        `UPDATE ai_model_configs SET deleted_at=now(), updated_at=now()
          WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL RETURNING id`,
        [request.params.id, user.workspaceId],
      );
      if (!deleted.rowCount) throw new HttpError(404, 'AI_MODEL_CONFIG_NOT_FOUND');
      await audit(client, user.workspaceId, user.id, 'ai_model_config.delete', 'ai_model_config', request.params.id, request.requestId);
      return { deleted: true, id: request.params.id };
    });
    return ok(request, outcome);
  });

  app.post<{ Body: TestModelsBody }>('/api/v1/ai-model-configs/test-models', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['baseUrl', 'apiKey'],
        properties: {
          baseUrl: { type: 'string', minLength: 1, maxLength: 500 },
          apiKey: { type: 'string', minLength: 1, maxLength: 500 },
        },
      },
    },
  }, async (request) => {
    await workspaceUser(request, writerRoles);
    const models = await fetchOpenAiModels(request.body.baseUrl, request.body.apiKey);
    return ok(request, { models, provider: 'openai-compatible' as const });
  });
}
