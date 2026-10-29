import { query } from '../../infrastructure/postgres.js';

export const settingsSections = ['general', 'data-sources', 'api-credentials', 'business-rules', 'security'] as const;
export type SettingsSection = (typeof settingsSections)[number];

export type GeneralSettings = {
  platformName: string;
  timezone: string;
  currency: 'CNY' | 'USD';
  refreshIntervalMinutes: number;
};

export type DataSourceSettings = {
  productSelectionSource: 'mock' | 'juliang_baiying' | 'doubao_search';
  thirdPartyEnabled: boolean;
};

export type BusinessRuleSettings = {
  stopLossSpend: number;
  stopLossRoi: number;
  autoScaleMultiplier: number;
  maxBudgetIncreasePercent: number;
  maxFissionCount: number;
  attributionClickWindowDays: number;
  attributionViewWindowDays: number;
};

export type ApiCredentialSettings = {
  providers: Record<string, {
    enabled: boolean;
    publicConfig: Record<string, unknown>;
  }>;
};

export type SecuritySettings = {
  auditRetentionDays: number;
  passwordMinLength: number;
};

export type SettingsValuesMap = {
  general: GeneralSettings;
  'data-sources': DataSourceSettings;
  'api-credentials': ApiCredentialSettings;
  'business-rules': BusinessRuleSettings;
  security: SecuritySettings;
};

export const defaultSettings: SettingsValuesMap = {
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
        publicConfig: {
          baseUrl: '',
        },
      },
      doubao_search: {
        enabled: false,
        publicConfig: { baseUrl: '', endpoint: '/responses', model: '', timeoutMs: 120000, maxRetries: 2 },
      },
      douyin_marketing: {
        enabled: false,
        publicConfig: {
          baseUrl: '',
          advertiserId: '',
          redirectUri: '',
        },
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
};

type JsonObject = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonObject =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function finiteNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

function stringValue(value: unknown, fallback: string, maximum = 120): string {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, maximum) : fallback;
}

export function validateTimeZone(value: unknown, fallback: string): string {
  const timezone = stringValue(value, fallback, 80);
  try {
    Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
    return timezone;
  } catch {
    return fallback;
  }
}

export function normalizeSettingsSection(section: string, values: unknown): SettingsValuesMap[SettingsSection] {
  if (!(settingsSections as readonly string[]).includes(section)) {
    throw new Error('INVALID_SETTINGS_SECTION');
  }
  const input = isRecord(values) ? values : {};

  if (section === 'general') {
    const currency = stringValue(input.currency, defaultSettings.general.currency, 3).toUpperCase();
    return {
      platformName: stringValue(input.platformName, defaultSettings.general.platformName),
      timezone: validateTimeZone(input.timezone, defaultSettings.general.timezone),
      currency: currency === 'USD' ? 'USD' : 'CNY',
      refreshIntervalMinutes: Math.round(finiteNumber(input.refreshIntervalMinutes, defaultSettings.general.refreshIntervalMinutes, 5, 1440)),
    };
  }

  if (section === 'data-sources') {
    const source = stringValue(input.productSelectionSource, defaultSettings['data-sources'].productSelectionSource, 40);
    return {
      productSelectionSource: source === 'juliang_baiying' || source === 'doubao_search' ? source : 'mock',
      thirdPartyEnabled: booleanValue(input.thirdPartyEnabled, defaultSettings['data-sources'].thirdPartyEnabled),
    };
  }

  if (section === 'api-credentials') {
    const providersInput = isRecord(input.providers) ? input.providers : {};
    const providers = { ...defaultSettings['api-credentials'].providers };
    for (const [provider, raw] of Object.entries(providersInput)) {
      const value = isRecord(raw) ? raw : {};
      providers[provider] = {
        enabled: booleanValue(value.enabled, false),
        publicConfig: isRecord(value.publicConfig) ? value.publicConfig : {},
      };
    }
    return { providers };
  }

  if (section === 'business-rules') {
    return {
      stopLossSpend: finiteNumber(input.stopLossSpend, defaultSettings['business-rules'].stopLossSpend, 0, 1_000_000),
      stopLossRoi: finiteNumber(input.stopLossRoi, defaultSettings['business-rules'].stopLossRoi, 0, 100),
      autoScaleMultiplier: finiteNumber(input.autoScaleMultiplier, defaultSettings['business-rules'].autoScaleMultiplier, 1, 10),
      maxBudgetIncreasePercent: Math.round(finiteNumber(input.maxBudgetIncreasePercent, defaultSettings['business-rules'].maxBudgetIncreasePercent, 1, 200)),
      maxFissionCount: Math.round(finiteNumber(input.maxFissionCount, defaultSettings['business-rules'].maxFissionCount, 1, 5)),
      attributionClickWindowDays: Math.round(finiteNumber(input.attributionClickWindowDays, defaultSettings['business-rules'].attributionClickWindowDays, 0, 90)),
      attributionViewWindowDays: Math.round(finiteNumber(input.attributionViewWindowDays, defaultSettings['business-rules'].attributionViewWindowDays, 0, 30)),
    };
  }

  return {
    auditRetentionDays: Math.round(finiteNumber(input.auditRetentionDays, defaultSettings.security.auditRetentionDays, 30, 3650)),
    passwordMinLength: Math.round(finiteNumber(input.passwordMinLength, defaultSettings.security.passwordMinLength, 8, 72)),
  };
}

export async function getWorkspaceSettings(workspaceId: string): Promise<SettingsValuesMap> {
  const result = await query<{ section: SettingsSection; values: unknown }>(
    `SELECT section, values FROM workspace_settings WHERE workspace_id=$1 AND section=ANY($2::text[])`,
    [workspaceId, settingsSections],
  );
  const merged = structuredClone(defaultSettings);
  for (const row of result?.rows ?? []) {
    merged[row.section] = normalizeSettingsSection(row.section, row.values) as never;
  }
  return merged;
}

export async function getWorkspaceSetting<K extends SettingsSection>(
  workspaceId: string,
  section: K,
): Promise<SettingsValuesMap[K]> {
  const settings = await getWorkspaceSettings(workspaceId);
  return settings[section];
}

export async function getBusinessRuleDefaults(workspaceId: string): Promise<BusinessRuleSettings> {
  return getWorkspaceSetting(workspaceId, 'business-rules');
}

export async function getGenerationDefaults(workspaceId: string): Promise<Pick<BusinessRuleSettings, 'maxFissionCount'>> {
  const settings = await getWorkspaceSetting(workspaceId, 'business-rules');
  return { maxFissionCount: settings.maxFissionCount };
}
