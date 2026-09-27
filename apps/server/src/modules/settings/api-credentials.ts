import { getWorkspaceSetting } from './service.js';
import { resolveWorkspaceSecret } from './secrets.js';

export type JuliangBaiyingRuntimeConfig = {
  enabled: boolean;
  baseUrl: string;
  accessToken: string;
  source: 'workspace' | 'environment' | 'none';
};

export type DoubaoSearchRuntimeConfig = {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  endpoint: string;
  timeoutMs: number;
  maxRetries: number;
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

function envDoubaoSearchConfig(): DoubaoSearchRuntimeConfig {
  const enabled = process.env.DOUBAO_SEARCH_ENABLED?.trim().toLowerCase() === 'true';
  const baseUrl = process.env.DOUBAO_SEARCH_BASE_URL?.trim() ?? '';
  const apiKey = process.env.DOUBAO_SEARCH_API_KEY?.trim() ?? '';
  const model = process.env.DOUBAO_SEARCH_MODEL?.trim() ?? '';
  const endpoint = process.env.DOUBAO_SEARCH_ENDPOINT?.trim() || '/responses';
  return {
    enabled: enabled && Boolean(baseUrl && apiKey && model),
    baseUrl,
    apiKey,
    model,
    endpoint,
    timeoutMs: Number(process.env.DOUBAO_SEARCH_TIMEOUT_MS ?? 120000),
    maxRetries: Number(process.env.DOUBAO_SEARCH_MAX_RETRIES ?? 2),
    source: enabled || baseUrl || apiKey || model ? 'environment' : 'none',
  };
}

export async function resolveDoubaoSearchRuntimeConfig(workspaceId: string): Promise<DoubaoSearchRuntimeConfig> {
  const stored = await getWorkspaceSetting(workspaceId, 'api-credentials');
  const provider = stored.providers.doubao_search;
  const publicConfig = provider?.publicConfig ?? {};
  const baseUrl = String(publicConfig.baseUrl ?? '').trim();
  const endpoint = String(publicConfig.endpoint ?? '').trim() || '/responses';
  const model = String(publicConfig.model ?? '').trim();
  const [apiKey] = await Promise.all([resolveWorkspaceSecret(workspaceId, 'doubao_search.api_key')]);
  if (provider?.enabled && baseUrl && model && apiKey) {
    return { enabled: true, baseUrl, apiKey, model, endpoint, timeoutMs: Number(publicConfig.timeoutMs ?? 120000), maxRetries: Number(publicConfig.maxRetries ?? 2), source: 'workspace' };
  }
  return envDoubaoSearchConfig();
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
