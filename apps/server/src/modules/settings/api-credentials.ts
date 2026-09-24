import { getWorkspaceSetting } from './service.js';
import { resolveWorkspaceSecret } from './secrets.js';

export type JuliangBaiyingRuntimeConfig = {
  enabled: boolean;
  baseUrl: string;
  accessToken: string;
  source: 'workspace' | 'environment' | 'none';
};

export type DouyinMarketingRuntimeConfig = {
  enabled: boolean;
  baseUrl: string;
  appId: string;
  secret: string;
  accessToken: string;
  advertiserId: string;
  redirectUri: string;
  source: 'workspace' | 'environment' | 'none';
};

function envJuliangBaiyingConfig(): JuliangBaiyingRuntimeConfig {
  const enabled = process.env.JULIANG_BAIYING_ENABLED?.trim().toLowerCase() === 'true';
  const baseUrl = process.env.JULIANG_BAIYING_BASE_URL?.trim() ?? '';
  const accessToken = process.env.JULIANG_BAIYING_ACCESS_TOKEN?.trim() ?? '';
  return {
    enabled,
    baseUrl,
    accessToken,
    source: enabled || baseUrl || accessToken ? 'environment' : 'none',
  };
}

export async function resolveJuliangBaiyingRuntimeConfig(
  workspaceId: string,
): Promise<JuliangBaiyingRuntimeConfig> {
  const stored = await getWorkspaceSetting(workspaceId, 'api-credentials');
  const provider = stored.providers.juliang_baiying;
  const baseUrl = String(provider?.publicConfig?.baseUrl ?? '').trim();
  const accessToken = await resolveWorkspaceSecret(workspaceId, 'juliang_baiying.access_token');
  if (provider?.enabled && baseUrl && accessToken) {
    return { enabled: true, baseUrl, accessToken, source: 'workspace' };
  }
  return envJuliangBaiyingConfig();
}

function envDouyinMarketingConfig(): DouyinMarketingRuntimeConfig {
  const baseUrl = process.env.PLATFORM_DOUYIN_MARKETING_BASE_URL?.trim() ?? '';
  const appId = process.env.PLATFORM_DOUYIN_MARKETING_APP_ID?.trim() ?? '';
  const secret = process.env.PLATFORM_DOUYIN_MARKETING_SECRET?.trim() ?? '';
  const accessToken = process.env.PLATFORM_DOUYIN_MARKETING_ACCESS_TOKEN?.trim() ?? '';
  const advertiserId = process.env.PLATFORM_DOUYIN_MARKETING_ADVERTISER_ID?.trim() ?? '';
  return {
    enabled: Boolean(baseUrl && appId && secret && accessToken && advertiserId),
    baseUrl,
    appId,
    secret,
    accessToken,
    advertiserId,
    redirectUri: process.env.PLATFORM_DOUYIN_MARKETING_REDIRECT_URI?.trim() ?? '',
    source: baseUrl || appId || secret || accessToken || advertiserId ? 'environment' : 'none',
  };
}

export async function resolveDouyinMarketingRuntimeConfig(
  workspaceId: string,
): Promise<DouyinMarketingRuntimeConfig> {
  const stored = await getWorkspaceSetting(workspaceId, 'api-credentials');
  const provider = stored.providers.douyin_marketing;
  const publicConfig = provider?.publicConfig ?? {};
  const [appId, secret, accessToken] = await Promise.all([
    resolveWorkspaceSecret(workspaceId, 'douyin_marketing.app_id'),
    resolveWorkspaceSecret(workspaceId, 'douyin_marketing.secret'),
    resolveWorkspaceSecret(workspaceId, 'douyin_marketing.access_token'),
  ]);
  const baseUrl = String(publicConfig.baseUrl ?? '').trim();
  const advertiserId = String(publicConfig.advertiserId ?? '').trim();
  const redirectUri = String(publicConfig.redirectUri ?? '').trim();
  if (provider?.enabled && baseUrl && appId && secret && accessToken && advertiserId) {
    return {
      enabled: true,
      baseUrl,
      appId,
      secret,
      accessToken,
      advertiserId,
      redirectUri,
      source: 'workspace',
    };
  }
  return envDouyinMarketingConfig();
}
