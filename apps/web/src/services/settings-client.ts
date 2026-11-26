import type {
  BackendSettingsSection,
  BackendSettingsSnapshot,
  BackendSettingsSections,
  BackendSettingsTestResult,
  BackendApiCredentialsSnapshot,
  BackendPublicSettings,
} from '../features/workspace/types';
import { apiBaseUrl, apiMode } from './api-config';
import { createHttpClient, type HttpClient } from './data/http-client';

export type SmtpSettingsInput = { host: string; port: number; secure: boolean; username: string; sender: string; senderName: string; replyTo: string; password?: string };
export type SmtpCheckResult = { status: 'passed' | 'failed'; checkedAt: string; errorCode: string | null };
export type SmtpChecks = { available: boolean; connection: SmtpCheckResult | null; testEmail: SmtpCheckResult | null };
export type SmtpSettingsSnapshot = Omit<SmtpSettingsInput, 'password'> & {
  password: { configured: boolean; masked: string }; source: 'settings' | 'environment';
  configuration?: { complete: boolean; passwordReadable: boolean; issues: string[] };
  checks?: SmtpChecks;
};

export interface SettingsClient {
  get(): Promise<BackendSettingsSnapshot>;
  getPublic(): Promise<BackendPublicSettings>;
  update<K extends BackendSettingsSection>(section: K, values: BackendSettingsSections[K]): Promise<{
    section: K;
    values: BackendSettingsSections[K];
    updatedAt: string;
  }>;
  test(target: 'database' | 'redis' | 'storage'): Promise<BackendSettingsTestResult>;
  getSmtp(): Promise<SmtpSettingsSnapshot>;
  saveSmtp(input: SmtpSettingsInput): Promise<SmtpSettingsSnapshot>;
  verifySmtp(): Promise<{ ok: boolean; message: string; checks?: SmtpChecks }>;
  testSmtp(to:string): Promise<{target:string;ok:boolean;message:string;checks?: SmtpChecks}>;
  getApiCredentials(): Promise<BackendApiCredentialsSnapshot>;
  updateApiCredential(provider: 'juliang_baiying' | 'doubao_search' | 'douyin_marketing', input: {
    enabled?: boolean;
    publicConfig?: Record<string, unknown>;
    secrets?: Record<string, string>;
  }): Promise<{ provider: string; values: BackendSettingsSections['api-credentials'] }>;
  changePassword(input: { currentPassword: string; newPassword: string }): Promise<{ changed: boolean; passwordMinLength: number }>;
}

const now = () => new Date().toISOString();

const mockSnapshot = (): BackendSettingsSnapshot => ({
  workspaceId: 'mock-workspace',
  generatedAt: now(),
  sections: {
    general: {
      platformName: '龙道智能带货',
      timezone: 'Asia/Shanghai',
      currency: 'CNY',
      refreshIntervalMinutes: 30,
    },
    'data-sources': {
      productSelectionSource: 'doubao_search',
      thirdPartyEnabled: false,
    },
    'api-credentials': {
      providers: {
        juliang_baiying: {
          enabled: false,
          publicConfig: { baseUrl: '' },
        },
        doubao_search: {
          enabled: false,
          publicConfig: { baseUrl: '', endpoint: '/responses', model: '', timeoutMs: 120000, maxRetries: 2 },
        },
        douyin_marketing: {
          enabled: false,
          publicConfig: { baseUrl: '', advertiserId: '', redirectUri: '' },
        },
      },
    },
    'business-rules': {
      stopLossSpend: 300,
      stopLossRoi: 1,
      autoScaleMultiplier: 1.2,
      maxBudgetIncreasePercent: 30,
      maxFissionCount: 5,
      attributionClickWindowDays: 7,
      attributionViewWindowDays: 1,
    },
    security: {
      auditRetentionDays: 180,
      passwordMinLength: 8,
    },
  },
  dataSourceStatus: {
    juliangBaiying: {
      enabled: false,
      baseUrl: '',
      baseUrlConfigured: false,
      accessToken: { configured: false, masked: '' },
    },
    doubaoSearch: { enabled: false, baseUrl: '', baseUrlConfigured: false, endpoint: '/responses', model: '', apiKey: { configured: false, masked: '' } },
    thirdPartyEnabled: false,
  },
  system: {
    database: { configured: false, status: 'not_configured' },
    redis: { configured: false, status: 'disabled' },
    workers: { enabled: false, status: 'disabled' },
    storage: { configured: false, provider: 'minio', bucket: 'longdao-assets', endpointConfigured: false },
    queues: [],
  },
});

export interface CreateSettingsClientOptions {
  mode?: 'mock' | 'server';
  baseUrl?: string;
  httpClient?: HttpClient;
}

export function createSettingsClient(options: CreateSettingsClientOptions = {}): SettingsClient {
  const mode = options.mode ?? apiMode;
  const root = (options.baseUrl ?? apiBaseUrl).replace(/\/+$/, '');
  const http = options.httpClient ?? createHttpClient({ baseUrl: root });
  let memory = mockSnapshot();
  let smtp: SmtpSettingsSnapshot = { host: '', port: 587, secure: false, username: '', sender: '', senderName: '', replyTo: '', password: { configured: false, masked: '' }, source: 'settings' };

  if (mode === 'mock') {
    return {
      get: async () => structuredClone({ ...memory, generatedAt: now() }),
      getPublic: async () => ({
        general: structuredClone(memory.sections.general),
        dataSources: structuredClone(memory.sections['data-sources']),
        generatedAt: now(),
      }),
      update: async (section, values) => {
        memory = {
          ...memory,
          generatedAt: now(),
          sections: { ...memory.sections, [section]: structuredClone(values) } as BackendSettingsSections,
        };
        return { section, values: structuredClone(values), updatedAt: now() };
      },
      getSmtp: async () => structuredClone(smtp),
      saveSmtp: async (input) => {
        smtp = { ...smtp, port: input.port, secure: input.secure };
        for (const key of ['host', 'username', 'sender', 'senderName', 'replyTo'] as const) {
          if (input[key].trim()) smtp[key] = input[key].trim();
        }
        if (input.password?.trim()) smtp.password = { configured: true, masked: '********' };
        return structuredClone(smtp);
      },
      verifySmtp: async () => ({ ok: true, message: 'SMTP 连接测试成功' }),
      testSmtp: async (to) => ({target:to,ok:true,message:'测试邮件已发送'}),
      test: async (target) => ({
        target,
        ok: true,
        message: `${target} mock connection is available`,
      }),
      getApiCredentials: async () => ({
        providers: {
          juliang_baiying: {
            ...memory.sections['api-credentials'].providers.juliang_baiying,
            secrets: { accessToken: { configured: false, maskedValue: '', updatedAt: null } },
          },
          doubao_search: {
            ...memory.sections['api-credentials'].providers.doubao_search,
            secrets: { apiKey: { configured: false, maskedValue: '', updatedAt: null } },
          },
        douyin_marketing: {
            ...memory.sections['api-credentials'].providers.douyin_marketing,
            secrets: {},
          },
        },
      }),
      updateApiCredential: async (provider, input) => {
        const providers = {
          ...memory.sections['api-credentials'].providers,
          [provider]: {
            enabled: input.enabled ?? memory.sections['api-credentials'].providers[provider]?.enabled ?? false,
            publicConfig: {
              ...(memory.sections['api-credentials'].providers[provider]?.publicConfig ?? {}),
              ...(input.publicConfig ?? {}),
            },
          },
        };
        memory = { ...memory, sections: { ...memory.sections, 'api-credentials': { providers } } };
        return { provider, values: { providers } };
      },
      changePassword: async () => ({ changed: true, passwordMinLength: memory.sections.security.passwordMinLength }),
    };
  }

  return {
    get: () => http.request<BackendSettingsSnapshot>('/api/v1/settings'),
    getPublic: () => http.request<BackendPublicSettings>('/api/v1/settings/public'),
    update: (section, values) => http.request(`/api/v1/settings/${section}`, {
      method: 'PATCH',
      body: { values },
    }),
    getSmtp: () => http.request('/api/v1/settings/smtp'),
    verifySmtp: () => http.request('/api/v1/settings/smtp/verify', { method: 'POST', body: {}, idempotencyKey: 'settings-smtp-verify:' + Date.now() }),
    saveSmtp: (input) => http.request('/api/v1/settings/smtp', {method:'PUT',body:input,idempotencyKey:`settings-smtp:${Date.now()}`}),
    testSmtp: (to) => http.request('/api/v1/settings/smtp/test', {method:'POST',body:{to},idempotencyKey:`settings-smtp-test:${Date.now()}`}),
    test: (target) => http.request<BackendSettingsTestResult>('/api/v1/settings/test', {
      method: 'POST',
      body: { target },
      idempotencyKey: `settings-test:${target}:${Date.now()}`,
    }),
    getApiCredentials: () => http.request<BackendApiCredentialsSnapshot>('/api/v1/settings/api-credentials'),
    updateApiCredential: (provider, input) => http.request(`/api/v1/settings/api-credentials/${provider}`, {
      method: 'PUT',
      body: input,
      idempotencyKey: `settings-api-credential:${provider}:${Date.now()}`,
    }),
    changePassword: (input) => http.request('/api/auth/password', {
      method: 'PUT',
      body: input,
      idempotencyKey: `auth-password-change:${Date.now()}`,
    }),
  };
}

export const settingsClient = createSettingsClient();
