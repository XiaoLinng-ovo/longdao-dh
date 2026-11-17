import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, audit, workspaceUser, uuidSchema } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { aiCapabilities, capabilitySourceStatus, readPlatformCapabilities, validAiBaseUrl, type AiCapability, type CapabilityRow } from '../infrastructure/ai-providers/platform-config.js';
import { workspaceCapabilitySources } from './platform-ai-sources.js';
import { accountForWorkspace, grantCredits, requireActive } from './billing/service.js';

type UserPolicyUpdate = {
  status?: 'active' | 'suspended';
  canUsePlatform?: boolean;
  canGenerateVideo?: boolean;
  videoGenerationLimit?: number | null;
  videoGenerationUsed?: number;
};

const userFields = `
  u.id, u.email, u.display_name AS "displayName", u.created_at AS "createdAt",
  COALESCE(p.status, 'active') AS status,
  COALESCE(p.can_use_platform, true) AS "canUsePlatform",
  COALESCE(p.can_generate_video, true) AS "canGenerateVideo",
  p.video_generation_limit AS "videoGenerationLimit",
  COALESCE(p.video_generation_used, 0) AS "videoGenerationUsed",
  w.id AS "workspaceId", w.name AS "workspaceName",
  COALESCE((SELECT m.role FROM memberships m WHERE m.user_id=u.id ORDER BY m.created_at LIMIT 1), 'brand_operator') AS role`;

async function platformAdmin(request: Parameters<typeof workspaceUser>[0]) {
  return workspaceUser(request, ['platform_admin']);
}

async function getUser(userId: string) {
  const result = await query(`SELECT ${userFields}
    FROM users u
    LEFT JOIN user_access_policies p ON p.user_id=u.id
    LEFT JOIN LATERAL (
      SELECT w.id, w.name FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
      WHERE m.user_id=u.id ORDER BY m.created_at LIMIT 1
    ) w ON true
    WHERE u.id=$1`, [userId]);
  return result?.rows[0];
}

function maskApiKey(key: string | null | undefined) {
  if (!key) return { hasApiKey: false, apiKeyMasked: '' };
  return { hasApiKey: true, apiKeyMasked: key.length <= 8 ? '****' : `${key.slice(0, 4)}****${key.slice(-4)}` };
}

function publicCapability(capability: AiCapability, row?: CapabilityRow) {
  const status = row ? capabilitySourceStatus(row) : 'unconfigured';
  return { capability, configured: Boolean(row && (row.baseUrl || row.model || row.sourceConfigId)),
    baseUrl: row?.baseUrl ?? '', model: row?.model ?? '', enabled: row?.enabled ?? false, voice: row?.voice ?? 'zf_001',
    sourceConfigId: row?.sourceConfigId ?? null, sourceName: row?.sourceName ?? null, sourceRevision: row?.sourceRevision ?? null,
    configUpdatedAt: row?.configUpdatedAt ?? null, sourceStatus: status,
    hasApiKey: Boolean(row?.apiKey?.trim()), apiKeyMasked: row?.apiKey?.trim() ? '********' : '' };
}

export async function registerPlatformAdminRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/ai-capabilities', async (request) => {
    const actor = await platformAdmin(request);
    const [sources, rows] = await Promise.all([workspaceCapabilitySources(actor.workspaceId), readPlatformCapabilities()]);
    return ok(request, { items: aiCapabilities.map(capability => ({
      ...sources.find(item => item.capability === capability), ...publicCapability(capability, rows.find(row => row.capability === capability)),
    })) });
  });

  app.put<{ Params: { capability: AiCapability }; Body: { enabled: boolean; voice?: string; sourceConfigId?: string | null } }>('/api/v1/admin/ai-capabilities/:capability', {
    preValidation: async request => {
      if (request.body && typeof request.body === 'object' && Object.keys(request.body).some(key => !['enabled', 'voice', 'sourceConfigId'].includes(key))) {
        throw new HttpError(400, 'AI_SOURCE_BINDING_REQUIRED', '共享能力只接受已有连接的引用，请在模型连接中修改地址、模型和密钥');
      }
    },
    schema: {
      params: { type: 'object', required: ['capability'], additionalProperties: false, properties: { capability: { type: 'string', enum: [...aiCapabilities] } } },
      body: { type: 'object', required: ['enabled'], additionalProperties: false, properties: {
        enabled: { type: 'boolean' }, voice: { type: 'string', maxLength: 100 }, sourceConfigId: { anyOf: [uuidSchema, { type: 'null' }] },
      } },
    },
  }, async (request) => {
    const actor = await platformAdmin(request);
    const body = request.body, capability = request.params.capability;
    const config = await withTransaction(async client => {
      if (body.sourceConfigId) {
        const source = await client.query<{ baseUrl: string; apiKey: string | null; model: string | null }>(`SELECT base_url AS "baseUrl", api_key AS "apiKey", model FROM ai_model_configs
          WHERE id=$1 AND workspace_id=$2 AND enabled=true AND deleted_at IS NULL FOR SHARE`, [body.sourceConfigId, actor.workspaceId]);
        const selected = source.rows[0];
        if (!selected) throw new HttpError(400, 'AI_SOURCE_UNAVAILABLE', '所选模型连接已停用、删除或不可访问，请刷新后重新选择');
        if (!validAiBaseUrl(selected.baseUrl) || !selected.model?.trim() || !selected.apiKey?.trim()) throw new HttpError(400, 'INVALID_AI_CONFIG', '所选连接需要有效地址、模型 ID 和 API Key');
      }
      await client.query('INSERT INTO platform_ai_capabilities(capability) VALUES($1) ON CONFLICT DO NOTHING', [capability]);
      await client.query('SELECT 1 FROM platform_ai_capabilities WHERE capability=$1 FOR UPDATE', [capability]);
      const [existing] = await readPlatformCapabilities(capability, client);
      const sourceConfigId = body.sourceConfigId === undefined ? existing.sourceConfigId : body.sourceConfigId;
      const currentStatus = capabilitySourceStatus(existing);
      if (body.enabled && !body.sourceConfigId && (body.sourceConfigId === null || !(currentStatus === 'bound' || (existing.enabled && currentStatus === 'legacy')))) {
        throw new HttpError(400, 'AI_SOURCE_REQUIRED', '启用共享能力前请选择可用的模型连接');
      }
      await client.query(`UPDATE platform_ai_capabilities SET source_config_id=$2,
        base_url=CASE WHEN $3 THEN '' ELSE base_url END, model=CASE WHEN $3 THEN '' ELSE model END,
        api_key=CASE WHEN $3 THEN NULL ELSE api_key END, enabled=$4, voice=COALESCE($5,voice), updated_by=$6, updated_at=now() WHERE capability=$1`,
        [capability, sourceConfigId, Boolean(body.sourceConfigId), body.enabled, capability === 'speech' ? body.voice?.trim() || null : null, actor.id]);
      await audit(client, actor.workspaceId, actor.id, 'admin.ai_capability.update', 'platform_ai_capabilities', actor.workspaceId, request.requestId);
      const [saved] = await readPlatformCapabilities(capability, client);
      return publicCapability(capability, saved);
    });
    return ok(request, { saved: true, config });
  });

  app.get('/api/v1/admin/users', async (request) => {
    await platformAdmin(request);
    const result = await query(`SELECT ${userFields}
      FROM users u
      LEFT JOIN user_access_policies p ON p.user_id=u.id
      LEFT JOIN LATERAL (
        SELECT w.id, w.name FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
        WHERE m.user_id=u.id ORDER BY m.created_at LIMIT 1
      ) w ON true
      ORDER BY u.created_at DESC, u.id DESC`);
    return ok(request, { items: result?.rows ?? [] });
  });

  app.post<{ Params: { userId: string }; Body: { workspaceId: string; credits: number; reason: string; idempotencyKey: string } }>('/api/v1/admin/users/:userId/credits', {
    schema: {
      params: { type: 'object', required: ['userId'], properties: { userId: uuidSchema } },
      body: { type: 'object', additionalProperties: false, required: ['workspaceId', 'credits', 'reason', 'idempotencyKey'], properties: {
        workspaceId: uuidSchema, credits: { type: 'integer', minimum: 1, maximum: 100000000 },
        reason: { type: 'string', minLength: 1, maxLength: 500, pattern: '.*\\S.*' }, idempotencyKey: uuidSchema,
      } },
    },
  }, async request => {
    const actor = await platformAdmin(request);
    const { userId } = request.params;
    const { workspaceId, credits, reason, idempotencyKey } = request.body;
    const created = await withTransaction(async client => {
      const recipient = await client.query("SELECT 1 FROM memberships WHERE user_id=$1 AND workspace_id=$2 AND role<>'platform_admin' FOR SHARE", [userId, workspaceId]);
      if (!recipient.rowCount || userId === actor.id) throw new HttpError(403, 'BILLING_RECIPIENT_INVALID', '只能向该工作空间的普通用户分配算力');
      const account = await accountForWorkspace(client, workspaceId, true);
      if (!account) throw new HttpError(404, 'BILLING_ACCOUNT_REQUIRED', '该组织尚未开通算力账户，请先由计费管理员开户');
      requireActive(account);
      const key = `admin-gift:${userId}:${idempotencyKey}`;
      const previous = (await client.query('SELECT total FROM billing_grants WHERE organization_id=$1 AND source_key=$2', [account.organizationId, key])).rows[0];
      if (previous && previous.total !== credits) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
      const added = await grantCredits(client, { organizationId: account.organizationId, workspaceId, actorId: actor.id, credits, kind: 'gift', key, note: reason.trim() });
      if (added) await audit(client, workspaceId, actor.id, 'billing.gift.issue', 'user', userId, request.requestId);
      return added;
    });
    return ok(request, { created });
  });

  app.patch<{ Params: { userId: string }; Body: UserPolicyUpdate }>('/api/v1/admin/users/:userId', {
    schema: {
      params: { type: 'object', required: ['userId'], properties: { userId: uuidSchema }, additionalProperties: false },
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['active', 'suspended'] },
          canUsePlatform: { type: 'boolean' },
          canGenerateVideo: { type: 'boolean' },
          // Keep null intact so the admin UI can clear the quota and restore unlimited generation.
          videoGenerationLimit: { type: ['integer', 'null'], minimum: 0 },
          videoGenerationUsed: { type: 'integer', minimum: 0 },
        },
      },
    },
  }, async (request) => {
    const actor = await platformAdmin(request);
    const body = request.body ?? {};
    if (request.params.userId === actor.id && (body.status === 'suspended' || body.canUsePlatform === false)) {
      throw new HttpError(400, 'ADMIN_SELF_DISABLE_DENIED', '不能停用当前管理员账号');
    }
    const updated = await withTransaction(async (client) => {
      const found = await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [request.params.userId]);
      if (!found.rowCount) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
      await client.query(`INSERT INTO user_access_policies(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING`, [request.params.userId]);
      const result = await client.query(`UPDATE user_access_policies SET
        status=COALESCE($2, status),
        can_use_platform=COALESCE($3, can_use_platform),
        can_generate_video=COALESCE($4, can_generate_video),
        video_generation_limit=CASE WHEN $5::boolean THEN $6::integer ELSE video_generation_limit END,
        video_generation_used=COALESCE($7, video_generation_used), updated_at=now()
        WHERE user_id=$1 RETURNING user_id`, [
          request.params.userId,
          body.status ?? null,
          body.canUsePlatform ?? null,
          body.canGenerateVideo ?? null,
          Object.prototype.hasOwnProperty.call(body, 'videoGenerationLimit'),
          body.videoGenerationLimit ?? null,
          body.videoGenerationUsed ?? null,
        ]);
      if (body.status === 'suspended' || body.canUsePlatform === false) {
        await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [request.params.userId]);
      }
      await audit(client, actor.workspaceId, actor.id, 'admin.user_policy.update', 'user', request.params.userId, request.requestId);
      return result.rows[0];
    });
    return ok(request, { ...(await getUser(updated.user_id)), updated: true });
  });

  app.get('/api/v1/admin/ai-config', async (request) => {
    await platformAdmin(request);
    const result = await query<{ baseUrl: string; apiKey: string | null; model: string | null; enabled: boolean }>(
      `SELECT base_url AS "baseUrl", api_key AS "apiKey", model, enabled FROM platform_ai_config WHERE id=true`,
    );
    const row = result?.rows[0] ?? { baseUrl: '', apiKey: null, model: null, enabled: false };
    return ok(request, { baseUrl: row.baseUrl, model: row.model, enabled: row.enabled, ...maskApiKey(row.apiKey) });
  });

  app.put<{ Body: { baseUrl?: string; apiKey?: string; model?: string; enabled?: boolean } }>('/api/v1/admin/ai-config', {
    schema: {
      body: { type: 'object', additionalProperties: false, required: ['baseUrl', 'model'], properties: {
        baseUrl: { type: 'string', maxLength: 500 }, apiKey: { type: 'string', maxLength: 500 }, model: { type: 'string', maxLength: 200 }, enabled: { type: 'boolean' },
      } },
    },
  }, async (request) => {
    const actor = await platformAdmin(request);
    const baseUrl = request.body.baseUrl?.trim().replace(/\/+$/, '') ?? '';
    const model = request.body.model?.trim() ?? '';
    if (!baseUrl || !model) throw new HttpError(400, 'INVALID_AI_CONFIG', 'Base URL 和模型不能为空');
    try {
      const url = new URL(baseUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid URL');
    } catch {
      throw new HttpError(400, 'INVALID_AI_CONFIG', '请输入有效的 HTTP 或 HTTPS Base URL');
    }
    await withTransaction(async (client) => {
      const existing = await client.query<{ apiKey: string | null }>('SELECT api_key AS "apiKey" FROM platform_ai_config WHERE id=true FOR UPDATE');
      if ((request.body.enabled ?? true) && !request.body.apiKey?.trim() && !existing.rows[0]?.apiKey) {
        throw new HttpError(400, 'AI_API_KEY_REQUIRED', '启用平台配置前请填写 API Key');
      }
      await client.query(`INSERT INTO platform_ai_config(id,base_url,api_key,model,enabled,updated_by)
        VALUES(true,$1,$2,$3,$4,$5)
        ON CONFLICT(id) DO UPDATE SET base_url=EXCLUDED.base_url,
          api_key=COALESCE(EXCLUDED.api_key, platform_ai_config.api_key), model=EXCLUDED.model,
          enabled=EXCLUDED.enabled, updated_by=EXCLUDED.updated_by, updated_at=now()`, [
            baseUrl, request.body.apiKey?.trim() || null, model, request.body.enabled ?? true, actor.id,
          ]);
      await audit(client, actor.workspaceId, actor.id, 'admin.ai_config.update', 'platform_ai_config', actor.workspaceId, request.requestId);
    });
    return ok(request, { saved: true });
  });
}
