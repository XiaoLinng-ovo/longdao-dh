import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../infrastructure/postgres.js';
import { HttpError, audit, platformUser, workspaceUser, uuidSchema } from '../infrastructure/http.js';
import { ok } from '../types.js';
import { aiCapabilities, capabilitySourceStatus, readPlatformCapabilities, validAiBaseUrl, type AiCapability, type CapabilityRow } from '../infrastructure/ai-providers/platform-config.js';
import { workspaceCapabilitySources } from './platform-ai-sources.js';
import { changeAccountPolicy, type PolicyChange } from './account-lifecycle.js';

type UserPolicyUpdate = PolicyChange & {
  status?: 'active' | 'suspended';
  canUsePlatform?: boolean;
  canGenerateVideo?: boolean;
  videoGenerationLimit?: number | null;
  videoGenerationUsed?: number;
};

const userFields = `
  u.id, u.email, u.display_name AS "displayName", u.created_at AS "createdAt",
  u.lifecycle_status AS "lifecycleStatus",
  COALESCE(p.status, 'active') AS status,
  COALESCE(p.can_use_platform, true) AS "canUsePlatform",
  COALESCE(p.can_generate_video, true) AS "canGenerateVideo",
  p.video_generation_limit AS "videoGenerationLimit",
  COALESCE(p.video_generation_used, 0) AS "videoGenerationUsed",
  w.id AS "workspaceId", w.name AS "workspaceName",
  CASE WHEN EXISTS(SELECT 1 FROM platform_administrators pa WHERE pa.user_id=u.id) THEN 'platform_admin' ELSE COALESCE(w.role,'brand_operator') END AS role`;

const userWorkspaceJoin = `LEFT JOIN LATERAL (
  SELECT w.id, w.name, m.role FROM memberships m
  JOIN workspaces w ON w.id=m.workspace_id
  JOIN organizations o ON o.id=w.organization_id
  WHERE m.user_id=u.id AND m.status='active' AND o.status='active'
  ORDER BY m.created_at, m.id LIMIT 1
) w ON true`;

async function platformAdmin(request: Parameters<typeof workspaceUser>[0]) {
  return workspaceUser(request, ['platform_admin']);
}

async function getUser(userId: string) {
  const result = await query(`SELECT ${userFields}
    FROM users u
    LEFT JOIN user_access_policies p ON p.user_id=u.id
    ${userWorkspaceJoin}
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

  app.get<{Querystring:{page?:number;pageSize?:number;search?:string;status?:string;role?:string}}>('/api/v1/admin/users', {schema:{querystring:{type:'object',additionalProperties:false,properties:{
    page:{type:'integer',minimum:1,maximum:1000000},pageSize:{type:'integer',minimum:1,maximum:100},search:{type:'string',maxLength:254},
    status:{type:'string',enum:['','active','suspended','restricted','closure_pending','closed']},role:{type:'string',maxLength:40}
  }}}}, async (request) => {
    await platformUser(request);
    if(request.query.page!==undefined) {
      const input=request.query,pageSize=input.pageSize??20;
      const directory=`SELECT ${userFields} FROM users u LEFT JOIN user_access_policies p ON p.user_id=u.id ${userWorkspaceJoin}`;
      const filter=`WHERE ($1='' OR strpos(lower(concat_ws(' ',id::text,email,"displayName","workspaceName",role)),lower($1))>0)
        AND ($2='' OR (CASE WHEN $2 IN ('closed','closure_pending') THEN "lifecycleStatus"=$2
          ELSE "lifecycleStatus"='active' AND CASE WHEN $2='restricted' THEN status='active' AND NOT "canUsePlatform" ELSE status=$2 END END))
        AND ($3='' OR role=$3)`;
      const values=[input.search?.trim()??'',input.status??'',input.role??''];
      const counts=(await query<{total:number}>(`WITH directory AS (${directory}) SELECT count(*)::int total FROM directory ${filter}`,values))!.rows[0];
      const page=Math.min(input.page??1,Math.max(1,Math.ceil(counts.total/pageSize)));
      const items=(await query(`WITH directory AS (${directory}) SELECT * FROM directory ${filter} ORDER BY "createdAt" DESC,id DESC LIMIT $4 OFFSET $5`,[...values,pageSize,(page-1)*pageSize]))!.rows;
      const summary=(await query(`WITH directory AS (${directory}) SELECT count(*)::int total,
        count(*) FILTER(WHERE "lifecycleStatus"='active' AND status='active' AND "canUsePlatform")::int available,
        count(*) FILTER(WHERE "lifecycleStatus"='active' AND status='active' AND "canUsePlatform" AND "canGenerateVideo")::int generating,
        count(*) FILTER(WHERE role='platform_admin')::int administrators FROM directory`))!.rows[0];
      return ok(request,{items,total:counts.total,page,pageSize,summary});
    }
    const result = await query(`SELECT ${userFields}
      FROM users u
      LEFT JOIN user_access_policies p ON p.user_id=u.id
      ${userWorkspaceJoin}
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
    await platformUser(request);
    throw new HttpError(410, 'CREDIT_ALLOCATION_RETIRED', '已改为全功能时长订阅，不再分配或扣除算力点数');
  });

  app.patch<{ Params: { userId: string }; Body: UserPolicyUpdate }>('/api/v1/admin/users/:userId', {
    schema: {
      params: { type: 'object', required: ['userId'], properties: { userId: uuidSchema }, additionalProperties: false },
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['active', 'suspended'] },
          reason: {type:'string',minLength:1,maxLength:500}, confirmTakeover:{type:'boolean'}, commandKey:uuidSchema,
          canUsePlatform: { type: 'boolean' },
          canGenerateVideo: { type: 'boolean' },
          // Keep null intact so the admin UI can clear the quota and restore unlimited generation.
          videoGenerationLimit: { type: ['integer', 'null'], minimum: 0 },
          videoGenerationUsed: { type: 'integer', minimum: 0 },
        },
      },
    },
  }, async (request) => {
    const actor = await platformUser(request);
    const body = request.body ?? {};
    const updated = await changeAccountPolicy(actor.id, request.params.userId, body, request.requestId);
    return ok(request, { ...(await getUser(updated.user_id)), updated: true });
  });

  app.get('/api/v1/admin/ai-config', async (request) => {
    await platformUser(request);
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
    const actor = await platformUser(request);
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
