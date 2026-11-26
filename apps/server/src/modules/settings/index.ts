import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../../infrastructure/postgres.js';
import { HttpError, audit, idParams, platformUser, workspaceUser } from '../../infrastructure/http.js';
import { isDatabaseConfigured } from '../../infrastructure/postgres.js';
import { isRedisConfigured, getRedisClient } from '../../infrastructure/redis.js';
import { getObjectStorage } from '../../infrastructure/storage.js';
import { getQueue, queueNames } from '../../infrastructure/jobs/queues.js';
import { ok } from '../../types.js';
import { getPlatformSmtpStatus, savePlatformSmtpConfig, sendSmtpTestEmail, verifySmtpConnection, SmtpCheckError } from './smtp.js';
import {
  defaultSettings,
  getWorkspaceSettings,
  normalizeSettingsSection,
  settingsSections,
  type BusinessRuleSettings,
  type GeneralSettings,
  type SettingsSection,
} from './service.js';
import {
  allowedSecretKeys,
  getWorkspaceSecretStatuses,
  saveWorkspaceSecrets,
  type AllowedSecretKey,
} from './secrets.js';

type UpdateBody = { values: Record<string, unknown> };
type TestBody = { target: 'database' | 'redis' | 'storage' };
type ApiCredentialBody = {
  enabled?: boolean;
  publicConfig?: Record<string, unknown>;
  secrets?: Partial<Record<AllowedSecretKey, string>>;
};

const updateSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['values'],
  properties: {
    values: { type: 'object', additionalProperties: true },
  },
};

function envConfigured(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

function maskSecret(value: string | undefined): { configured: boolean; masked: string } {
  const normalized = value?.trim() ?? '';
  if (!normalized) return { configured: false, masked: '' };
  if (normalized.length <= 8) return { configured: true, masked: '****' };
  return { configured: true, masked: `${normalized.slice(0, 4)}****${normalized.slice(-4)}` };
}

async function systemStatus() {
  const storage = getObjectStorage();
  const redisConfigured = isRedisConfigured();
  let databaseStatus: 'connected' | 'not_configured' | 'unavailable' = 'not_configured';
  if (isDatabaseConfigured()) {
    try {
      await query('SELECT 1');
      databaseStatus = 'connected';
    } catch {
      databaseStatus = 'unavailable';
    }
  }
  return {
    database: { configured: isDatabaseConfigured(), status: databaseStatus },
    redis: { configured: redisConfigured, status: redisConfigured ? 'configured' : 'disabled' },
    workers: { enabled: process.env.ENABLE_WORKERS === 'true', status: process.env.ENABLE_WORKERS === 'true' ? 'enabled' : 'disabled' },
    storage: {
      configured: storage.isConfigured(),
      provider: storage.storageProvider,
      bucket: storage.defaultBucket,
      endpointConfigured: envConfigured('STORAGE_ENDPOINT'),
    },
    queues: queueNames.map((name) => ({ name, configured: Boolean(getQueue(name) && redisConfigured) })),
  };
}

export async function registerSettingsRoutes(app: FastifyInstance) {
  function smtpError(error: unknown, fallback: 'SMTP_VERIFY_FAILED' | 'SMTP_TEST_FAILED'): never {
    const code = error instanceof SmtpCheckError ? error.code : fallback;
    const message = code === 'SMTP_DIAGNOSTICS_REQUIRED' ? '邮箱测试功能待更新，请联系平台管理员'
      : code === 'SMTP_RESULT_UNRECORDED' ? '邮箱测试已执行，但结果暂时无法确认，请先核对状态，不要重复发送'
      : code === 'SMTP_VERIFY_FAILED' ? 'SMTP 连接测试失败，请检查邮箱配置或稍后重试'
      : '测试邮件发送失败，请检查邮箱配置或稍后重试';
    throw new HttpError(503, code, message);
  }
  app.get('/api/v1/settings/smtp', async (request) => {
    await platformUser(request);
    return ok(request, await getPlatformSmtpStatus());
  });

  app.put<{ Body: { host: string; port: number; secure: boolean; username: string; sender: string; senderName?: string; replyTo?: string; password?: string } }>('/api/v1/settings/smtp', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['host','port','secure','username','sender'], properties: { host: { type:'string', maxLength:255 }, port: {type:'integer',minimum:1,maximum:65535}, secure:{type:'boolean'}, username:{type:'string',maxLength:254}, sender:{type:'string',maxLength:254}, senderName:{type:'string',maxLength:100}, replyTo:{type:'string',maxLength:254}, password:{type:'string',maxLength:2000} } } },
  }, async (request) => {
    const user = await platformUser(request);
    await savePlatformSmtpConfig({ ...request.body, replyTo: request.body.replyTo ?? '', password: request.body.password ?? '' }, user.id, request.requestId, user.workspaceId);
    return ok(request, await getPlatformSmtpStatus());
  });

  app.post('/api/v1/settings/smtp/verify', async (request) => {
    await platformUser(request);
    try { const checks = await verifySmtpConnection(); return ok(request, { ok: true, message: 'SMTP 连接测试成功', checks }); }
    catch (error) { smtpError(error, 'SMTP_VERIFY_FAILED'); }
  });

  app.post<{ Body: { to: string } }>('/api/v1/settings/smtp/test', {
    schema: { body: { type:'object', additionalProperties:false, required:['to'], properties:{ to:{type:'string',format:'email',maxLength:254} } } },
  }, async (request) => {
    await platformUser(request);
    try { const checks = await sendSmtpTestEmail(request.body.to); return ok(request, { target: request.body.to, ok: true, message: '测试邮件已发送', checks }); }
    catch (error) { smtpError(error, 'SMTP_TEST_FAILED'); }
  });
  app.get('/api/v1/settings/public', async (request) => {
    const user = await workspaceUser(request);
    const settings = await getWorkspaceSettings(user.workspaceId);
    return ok(request, {
      general: settings.general,
      dataSources: settings['data-sources'],
      generatedAt: new Date().toISOString(),
    });
  });

  app.get('/api/v1/settings', async (request) => {
    const user = await workspaceUser(request, ['platform_admin']);
    const settings = await getWorkspaceSettings(user.workspaceId);
    const secretStatuses = await getWorkspaceSecretStatuses(user.workspaceId, allowedSecretKeys);
    const juliangConfig = settings['api-credentials'].providers.juliang_baiying;
    const configuredBaseUrl = String(juliangConfig?.publicConfig?.baseUrl ?? '').trim();
    const doubaoConfig = settings['api-credentials'].providers.doubao_search;
    const doubaoBaseUrl = String(doubaoConfig?.publicConfig?.baseUrl ?? '').trim();
    return ok(request, {
      workspaceId: user.workspaceId,
      generatedAt: new Date().toISOString(),
      sections: settings,
      dataSourceStatus: {
        juliangBaiying: {
          enabled: Boolean(juliangConfig?.enabled) || process.env.JULIANG_BAIYING_ENABLED?.trim().toLowerCase() === 'true',
          baseUrl: configuredBaseUrl || process.env.JULIANG_BAIYING_BASE_URL?.trim() || '',
          baseUrlConfigured: Boolean(configuredBaseUrl || envConfigured('JULIANG_BAIYING_BASE_URL')),
          accessToken: secretStatuses['juliang_baiying.access_token'].configured
            ? { configured: true, masked: secretStatuses['juliang_baiying.access_token'].maskedValue }
            : maskSecret(process.env.JULIANG_BAIYING_ACCESS_TOKEN),
        },
        doubaoSearch: {
          enabled: Boolean(doubaoConfig?.enabled) || process.env.DOUBAO_SEARCH_ENABLED?.trim().toLowerCase() === 'true',
          baseUrl: doubaoBaseUrl || process.env.DOUBAO_SEARCH_BASE_URL?.trim() || '',
          baseUrlConfigured: Boolean(doubaoBaseUrl || envConfigured('DOUBAO_SEARCH_BASE_URL')),
          endpoint: String(doubaoConfig?.publicConfig?.endpoint ?? process.env.DOUBAO_SEARCH_ENDPOINT ?? '/responses'),
          model: String(doubaoConfig?.publicConfig?.model ?? process.env.DOUBAO_SEARCH_MODEL ?? ''),
          apiKey: secretStatuses['doubao_search.api_key'].configured ? { configured: true, masked: secretStatuses['doubao_search.api_key'].maskedValue } : maskSecret(process.env.DOUBAO_SEARCH_API_KEY),
        },
        thirdPartyEnabled: settings['data-sources'].thirdPartyEnabled,
      },
      system: await systemStatus(),
    });
  });

  app.get('/api/v1/settings/api-credentials', async (request) => {
    const user = await workspaceUser(request, ['platform_admin']);
    const settings = await getWorkspaceSettings(user.workspaceId);
    const statuses = await getWorkspaceSecretStatuses(user.workspaceId, allowedSecretKeys);
    return ok(request, {
      providers: {
        juliang_baiying: {
          ...(settings['api-credentials'].providers.juliang_baiying ?? { enabled: false, publicConfig: {} }),
          secrets: {
            accessToken: statuses['juliang_baiying.access_token'],
          },
        },
        doubao_search: {
          ...(settings['api-credentials'].providers.doubao_search ?? { enabled: false, publicConfig: {} }),
          secrets: {
            apiKey: statuses['doubao_search.api_key'],
          },
        },
        douyin_marketing: {
          ...(settings['api-credentials'].providers.douyin_marketing ?? { enabled: false, publicConfig: {} }),
          secrets: {
            appId: statuses['douyin_marketing.app_id'],
            secret: statuses['douyin_marketing.secret'],
            accessToken: statuses['douyin_marketing.access_token'],
          },
        },
      },
    });
  });

  app.put<{ Params: { provider: 'juliang_baiying' | 'doubao_search' | 'douyin_marketing' }; Body: ApiCredentialBody }>('/api/v1/settings/api-credentials/:provider', {
    schema: {
      params: {
        type: 'object',
        additionalProperties: false,
        required: ['provider'],
        properties: { provider: { type: 'string', enum: ['juliang_baiying', 'doubao_search', 'douyin_marketing'] } },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          enabled: { type: 'boolean' },
          publicConfig: { type: 'object', additionalProperties: true },
          secrets: {
            type: 'object',
            additionalProperties: false,
            properties: {
              'juliang_baiying.access_token': { type: 'string', maxLength: 2000 },
              'doubao_search.api_key': { type: 'string', maxLength: 4000 },
              'douyin_marketing.app_id': { type: 'string', maxLength: 1000 },
              'douyin_marketing.secret': { type: 'string', maxLength: 2000 },
              'douyin_marketing.access_token': { type: 'string', maxLength: 4000 },
            },
          },
        },
      },
    },
  }, async (request) => {
    const user = await workspaceUser(request, ['platform_admin']);
    const current = await getWorkspaceSettings(user.workspaceId);
    const providers = structuredClone(current['api-credentials'].providers);
    providers[request.params.provider] = {
      enabled: request.body.enabled ?? providers[request.params.provider]?.enabled ?? false,
      publicConfig: {
        ...(providers[request.params.provider]?.publicConfig ?? {}),
        ...(request.body.publicConfig ?? {}),
      },
    };
    const values = normalizeSettingsSection('api-credentials', { providers });
    await withTransaction(async (client) => {
      const row = await client.query<{ id: string }>(
        `INSERT INTO workspace_settings(workspace_id, section, values, updated_by)
         VALUES($1,'api-credentials',$2::jsonb,$3)
         ON CONFLICT (workspace_id, section)
         DO UPDATE SET values=EXCLUDED.values, updated_by=EXCLUDED.updated_by, updated_at=now()
         RETURNING id`,
        [user.workspaceId, JSON.stringify(values), user.id],
      );
      await audit(client, user.workspaceId, user.id, `settings.api-credentials.${request.params.provider}.update`, 'workspace_settings', row.rows[0].id, request.requestId);
    });
    await saveWorkspaceSecrets({
      workspaceId: user.workspaceId,
      actorUserId: user.id,
      requestId: request.requestId,
      secrets: request.body.secrets ?? {},
    });
    return ok(request, { provider: request.params.provider, values });
  });

  app.patch<{ Params: { section: string }; Body: UpdateBody }>('/api/v1/settings/:section', {
    schema: {
      params: {
        type: 'object',
        additionalProperties: false,
        required: ['section'],
        properties: { section: { type: 'string', enum: [...settingsSections] } },
      },
      body: updateSchema,
    },
  }, async (request) => {
    const user = await workspaceUser(request, ['platform_admin']);
    const section = request.params.section as SettingsSection;
    const values = normalizeSettingsSection(section, request.body.values);

    const saved = await withTransaction(async (client) => {
      const result = await client.query<{ id: string; values: unknown; updatedAt: string }>(
        `INSERT INTO workspace_settings(workspace_id, section, values, updated_by)
         VALUES($1,$2,$3::jsonb,$4)
         ON CONFLICT (workspace_id, section)
         DO UPDATE SET values=EXCLUDED.values, updated_by=EXCLUDED.updated_by, updated_at=now()
         RETURNING id, values, updated_at::text AS "updatedAt"`,
        [user.workspaceId, section, JSON.stringify(values), user.id],
      );

      if (section === 'general') {
        const general = values as GeneralSettings;
        await client.query('UPDATE workspaces SET timezone=$2, updated_at=now() WHERE id=$1', [
          user.workspaceId,
          general.timezone,
        ]);
      }
      if (section === 'business-rules') {
        const rules = values as BusinessRuleSettings;
        await client.query(
          `UPDATE workspaces
              SET attribution_click_window_days=$2,
                  attribution_view_window_days=$3,
                  updated_at=now()
            WHERE id=$1`,
          [user.workspaceId, rules.attributionClickWindowDays, rules.attributionViewWindowDays],
        );
      }

      await audit(client, user.workspaceId, user.id, `settings.${section}.update`, 'workspace_settings', result.rows[0].id, request.requestId);
      return { section, values: result.rows[0].values, updatedAt: result.rows[0].updatedAt };
    });

    return ok(request, saved);
  });

  app.post<{ Body: TestBody }>('/api/v1/settings/test', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['target'],
        properties: { target: { type: 'string', enum: ['database', 'redis', 'storage'] } },
      },
    },
  }, async (request) => {
    await workspaceUser(request, ['platform_admin']);
    const target = request.body.target;
    try {
      if (target === 'database') {
        if (!isDatabaseConfigured()) throw new Error('DATABASE_NOT_CONFIGURED');
        await query('SELECT 1');
        return ok(request, { target, ok: true, message: 'PostgreSQL connection is available' });
      }
      if (target === 'redis') {
        if (!isRedisConfigured()) throw new Error('REDIS_NOT_CONFIGURED');
        await getRedisClient().ping();
        return ok(request, { target, ok: true, message: 'Redis connection is available' });
      }
      const storage = getObjectStorage();
      if (!storage.isConfigured()) throw new Error('STORAGE_CREDENTIALS_NOT_CONFIGURED');
      await storage.ensureBucket();
      return ok(request, { target, ok: true, message: 'Object storage bucket is available' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new HttpError(503, 'SETTINGS_TEST_FAILED', message);
    }
  });
}
