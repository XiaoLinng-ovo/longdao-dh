import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { describeAiNetworkFailure } from '../infrastructure/ai-providers/network-failure.js';
import { validAiBaseUrl, type AiCapability } from '../infrastructure/ai-providers/platform-config.js';
import { HttpError, workspaceUser, writerRoles, uuidSchema, idParams, audit } from '../infrastructure/http.js';
import { ok } from '../types.js';

export type AiModelProvider = 'openai-compatible';

const fields = `id, workspace_id AS "workspaceId", name, provider, base_url AS "baseUrl",
  model, enabled, is_default AS "isDefault",
  created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt", config_revision AS revision`;
const boundCapabilities = `ARRAY(SELECT capability FROM platform_ai_capabilities
  WHERE source_config_id=ai_model_configs.id ORDER BY capability) AS "boundCapabilities"`;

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
  revision: number;
  boundCapabilities?: AiCapability[];
};

type CreateBody = {
  name: string;
  baseUrl: string;
  apiKey?: string;
  model?: string;
  enabled?: boolean;
  isDefault?: boolean;
};

type UpdateBody = Partial<CreateBody> & { confirmSharedChange?: boolean };

type TestModelsBody = {
  baseUrl: string;
  apiKey: string;
};

type ConnectionTestRow = {
  id: string;
  baseUrl: string;
  apiKey: string | null;
  model: string | null;
};

export type AiModelConnectionTestResult = {
  provider: AiModelProvider;
  durationMs: number;
  model: string | null;
  modelAvailable: boolean | null;
  modelCount: number;
};

const MODEL_LIST_TIMEOUT_MS = 10_000;

function maskApiKey(key: string | null | undefined): { hasApiKey: boolean; apiKeyMasked: string } {
  if (!key) return { hasApiKey: false, apiKeyMasked: '' };
  return { hasApiKey: true, apiKeyMasked: '********' };
}

function toConfig(row: ConfigRow) {
  const { apiKey, ...rest } = row;
  return { ...rest, ...maskApiKey(apiKey) };
}

function normalizeBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  if (!validAiBaseUrl(normalized)) throw new HttpError(400, 'INVALID_AI_CONFIG', '请输入有效的 HTTP 或 HTTPS Base URL，不含密钥、查询参数或片段');
  return normalized;
}

function modelsEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  return /\/v1$/.test(base) ? `${base}/models` : `${base}/v1/models`;
}

export async function probeOpenAiModels(
  baseUrl: string,
  apiKey: string | null,
  timeoutMs = MODEL_LIST_TIMEOUT_MS,
): Promise<{ models: Array<{ id: string; ownedBy: string | null; created: number | null }>; durationMs: number }> {
  const url = modelsEndpoint(baseUrl);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  let text: string;
  let phase: 'request' | 'response' = 'request';
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    response = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      redirect: 'error',
    });
    phase = 'response';
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (reader) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 2 * 1024 * 1024) throw new HttpError(502, 'AI_MODEL_TEST_INVALID_RESPONSE', '模型列表响应过大');
        chunks.push(chunk.value);
      }
    } finally { await reader?.cancel().catch(() => undefined); }
    text = Buffer.concat(chunks).toString('utf8');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const timedOut = controller.signal.aborted;
    const failure = describeAiNetworkFailure(error, url, { timedOut, timeoutMs, phase });
    const isTimeout = timedOut || failure.networkCode === 'UND_ERR_CONNECT_TIMEOUT' || failure.networkCode === 'ETIMEDOUT';
    throw new HttpError(isTimeout ? 504 : 502, isTimeout ? 'AI_MODEL_TEST_TIMEOUT' : 'AI_MODEL_TEST_NETWORK_ERROR', failure.message);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(502, 'AI_MODEL_TEST_AUTH_FAILED', `API Key 无效或无权限（HTTP ${response.status}）`);
    }
    throw new HttpError(502, 'AI_MODEL_TEST_HTTP_ERROR', `模型服务返回 HTTP ${response.status}`);
  }

  let json: { data?: unknown; models?: unknown; error?: { message?: string } } | unknown[];
  try {
    json = JSON.parse(text) as typeof json;
  } catch {
    throw new HttpError(502, 'AI_MODEL_TEST_INVALID_RESPONSE', '模型服务返回了非 JSON 响应，请检查 Base URL 是否指向 OpenAI 兼容接口。');
  }
  const rawModels = Array.isArray(json)
    ? json
    : json && typeof json === 'object' && Array.isArray(json.data)
      ? json.data
      : json && typeof json === 'object' && Array.isArray(json.models)
        ? json.models
        : null;
  if (!rawModels) {
    throw new HttpError(502, 'AI_MODEL_TEST_INVALID_RESPONSE', '模型服务未返回标准模型列表');
  }
  const models = rawModels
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
  return { models, durationMs: Date.now() - startedAt };
}

export async function fetchOpenAiModels(baseUrl: string, apiKey: string) {
  return (await probeOpenAiModels(baseUrl, apiKey)).models;
}

async function setDefault(client: { query: typeof query }, workspaceId: string, configId?: string) {
  await client.query(
    `UPDATE ai_model_configs SET is_default=false, updated_at=now()
      WHERE workspace_id=$1 AND deleted_at IS NULL AND is_default AND id IS DISTINCT FROM $2`,
    [workspaceId, configId ?? null],
  );
}

export async function registerAiModelRoutes(app: FastifyInstance) {
  app.get('/api/v1/ai-model-configs', async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const result = await query<ConfigRow>(
      `SELECT ${fields}, api_key AS "apiKey", ${boundCapabilities} FROM ai_model_configs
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
        confirmSharedChange: { type: 'boolean' },
      },
    } },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const body = request.body;
    const outcome = await withTransaction(async (client) => {
      const current = await client.query<ConfigRow>(
        `SELECT ${fields}, api_key AS "apiKey" FROM ai_model_configs WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL FOR UPDATE`,
        [request.params.id, user.workspaceId],
      );
      if (!current.rowCount) throw new HttpError(404, 'AI_MODEL_CONFIG_NOT_FOUND');
      const before = current.rows[0];
      // Separate statement: see any binding committed while acquiring the source lock.
      const uses = (await client.query<{ capability: AiCapability }>('SELECT capability FROM platform_ai_capabilities WHERE source_config_id=$1 ORDER BY capability', [before.id])).rows.map(row => row.capability);
      const url = body.baseUrl ? normalizeBaseUrl(body.baseUrl) : null;
      const model = body.model?.trim() || null, key = body.apiKey?.trim() || null;
      if (uses.length && user.role !== 'platform_admin') throw new HttpError(403, 'AI_SOURCE_ADMIN_REQUIRED', '平台共享连接只能由平台管理员修改');
      if (uses.length && ((url !== null && url !== before.baseUrl) || (model !== null && model !== before.model) || (key !== null && key !== before.apiKey) || (body.enabled !== undefined && body.enabled !== before.enabled)) && !body.confirmSharedChange) {
        throw new HttpError(409, 'AI_SOURCE_CHANGE_CONFIRMATION_REQUIRED', `该连接正在绑定 ${uses.length} 项平台能力，请确认影响后再保存`);
      }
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
         url, key, model,
         body.enabled ?? null,
         body.isDefault ?? null],
      );
      await audit(client, user.workspaceId, user.id, 'ai_model_config.update', 'ai_model_config', request.params.id, request.requestId);
      return { ...updated.rows[0], boundCapabilities: uses };
    });
    return ok(request, toConfig(outcome));
  });

  app.delete<{ Params: { id: string } }>('/api/v1/ai-model-configs/:id', { schema: { params: idParams } }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const outcome = await withTransaction(async (client) => {
      const locked = await client.query('SELECT 1 FROM ai_model_configs WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL FOR UPDATE', [request.params.id, user.workspaceId]);
      if (!locked.rowCount) throw new HttpError(404, 'AI_MODEL_CONFIG_NOT_FOUND');
      const refs = await client.query('SELECT 1 FROM platform_ai_capabilities WHERE source_config_id=$1 LIMIT 1', [request.params.id]);
      if (refs.rowCount) throw new HttpError(409, 'AI_SOURCE_IN_USE', '此连接仍被平台能力引用，请先替换绑定，或停用并解除绑定后再删除');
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

  app.post<{ Params: { id: string } }>('/api/v1/ai-model-configs/:id/test-connection', {
    schema: { params: idParams },
  }, async (request) => {
    const user = await workspaceUser(request, writerRoles);
    const result = await query<ConnectionTestRow>(
      `SELECT id, base_url AS "baseUrl", api_key AS "apiKey", model
         FROM ai_model_configs
        WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL`,
      [request.params.id, user.workspaceId],
    );
    const config = result?.rows[0];
    if (!config) throw new HttpError(404, 'AI_MODEL_CONFIG_NOT_FOUND');

    const probe = await probeOpenAiModels(config.baseUrl, config.apiKey);
    const modelAvailable = config.model ? probe.models.some((model) => model.id === config.model) : null;
    const response: AiModelConnectionTestResult = {
      provider: 'openai-compatible',
      durationMs: probe.durationMs,
      model: config.model,
      modelAvailable,
      modelCount: probe.models.length,
    };
    return ok(request, response);
  });
}
