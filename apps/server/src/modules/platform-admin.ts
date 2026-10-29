import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, audit, workspaceUser, uuidSchema } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { aiCapabilities, type AiCapability } from '../infrastructure/ai-providers/platform-config.js';
import { workspaceCapabilitySources } from './platform-ai-sources.js';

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

export async function registerPlatformAdminRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/ai-capabilities', async (request) => {
    const actor = await platformAdmin(request);
    const sources = await workspaceCapabilitySources(actor.workspaceId);
    const result = await query<{ capability: AiCapability; baseUrl: string; apiKey: string | null; model: string; enabled: boolean; voice: string }>(
      `SELECT capability, base_url AS "baseUrl", api_key AS "apiKey", model, enabled, voice FROM platform_ai_capabilities`);
    return ok(request, { items: aiCapabilities.map((capability) => {
      const row = result?.rows.find(item => item.capability === capability);
      return { ...sources.find(item => item.capability === capability), capability, configured: Boolean(row), baseUrl: row?.baseUrl ?? '', model: row?.model ?? '', enabled: row?.enabled ?? false, voice: row?.voice ?? 'zf_001', ...maskApiKey(row?.apiKey) };
    }) });
  });

  app.put<{ Params: { capability: AiCapability }; Body: { baseUrl: string; model: string; apiKey?: string; enabled: boolean; voice?: string; sourceConfigId?: string } }>('/api/v1/admin/ai-capabilities/:capability', {
    schema: {
      params: { type: 'object', required: ['capability'], additionalProperties: false, properties: { capability: { type: 'string', enum: [...aiCapabilities] } } },
      body: { type: 'object', required: ['baseUrl', 'model', 'enabled'], additionalProperties: false, properties: {
        baseUrl: { type: 'string', maxLength: 500 }, model: { type: 'string', maxLength: 200 }, apiKey: { type: 'string', maxLength: 500 }, enabled: { type: 'boolean' }, voice: { type: 'string', maxLength: 100 }, sourceConfigId: uuidSchema,
      } },
    },
  }, async (request) => {
    const actor = await platformAdmin(request);
    const body = request.body, capability = request.params.capability;
    const baseUrl = body.baseUrl.trim().replace(/\/+$/, ''), model = body.model.trim();
    if (baseUrl) {
      try {
        const url = new URL(baseUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid URL');
      } catch { throw new HttpError(400, 'INVALID_AI_CONFIG', '请输入有效的 HTTP 或 HTTPS Base URL'); }
    }
    if (body.enabled && (!baseUrl || !model)) throw new HttpError(400, 'INVALID_AI_CONFIG', '启用专用模型前请填写 Base URL 和模型');
    const config = await withTransaction(async client => {
      let apiKey = body.apiKey?.trim() || null;
      if (body.sourceConfigId) {
        if (apiKey) throw new HttpError(400, 'INVALID_AI_CONFIG', '选择已有连接时无需填写 API Key');
        const source = await client.query<{ baseUrl: string; apiKey: string | null }>(`SELECT base_url AS "baseUrl", api_key AS "apiKey" FROM ai_model_configs
          WHERE id=$1 AND workspace_id=$2 AND enabled=true AND deleted_at IS NULL FOR SHARE`, [body.sourceConfigId, actor.workspaceId]);
        if (!source.rows[0]) throw new HttpError(400, 'AI_SOURCE_UNAVAILABLE', '所选模型连接已停用、删除或不可访问，请刷新后重新选择');
        if (source.rows[0].baseUrl.trim().replace(/\/+$/, '') !== baseUrl) throw new HttpError(400, 'AI_SOURCE_CHANGED', '所选连接地址已变化，请刷新后重新选择');
        if (!source.rows[0].apiKey?.trim()) throw new HttpError(400, 'AI_API_KEY_REQUIRED', '所选模型连接尚未配置 API Key');
        apiKey = source.rows[0].apiKey.trim();
      }
      // Insert before locking so simultaneous first saves cannot discard a key.
      await client.query('INSERT INTO platform_ai_capabilities(capability) VALUES($1) ON CONFLICT DO NOTHING', [capability]);
      const existing = await client.query<{ apiKey: string | null }>('SELECT api_key AS "apiKey" FROM platform_ai_capabilities WHERE capability=$1 FOR UPDATE', [capability]);
      if (body.enabled && !apiKey && !existing.rows[0]?.apiKey) throw new HttpError(400, 'AI_API_KEY_REQUIRED', '启用共享模型前请填写 API Key');
      const updated = await client.query<{ capability: AiCapability; baseUrl: string; apiKey: string | null; model: string; enabled: boolean; voice: string }>(`UPDATE platform_ai_capabilities SET base_url=$2, model=$3, api_key=COALESCE($4,api_key), enabled=$5, voice=$6, updated_by=$7, updated_at=now() WHERE capability=$1
        RETURNING capability, base_url AS "baseUrl", api_key AS "apiKey", model, enabled, voice`,
        [capability, baseUrl, model, apiKey, body.enabled, body.voice?.trim() || 'zf_001', actor.id]);
      await audit(client, actor.workspaceId, actor.id, 'admin.ai_capability.update', 'platform_ai_capabilities', actor.workspaceId, request.requestId);
      const { apiKey: savedKey, ...saved } = updated.rows[0];
      return { ...saved, configured: true, ...maskApiKey(savedKey) };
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
