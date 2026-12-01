export type BuyinCredentials = Record<string, unknown>;

export type BuyinAuthorizedSubject = {
  type: string;
  id: string;
  displayName: string;
};

export type BuyinCapabilities = {
  productSearch: boolean;
  productDetail: boolean;
  sku: boolean;
  popularVideos: false;
};

export type BuyinExchangeResult = {
  credentials: BuyinCredentials;
  subject: BuyinAuthorizedSubject;
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
};

export interface BuyinSelectedAllianceAdapter {
  buildAuthorizationUrl(input: { state: string; redirectUri: string }): Promise<string>;
  exchangeAuthorizationCode(input: { code: string; redirectUri: string }): Promise<BuyinExchangeResult>;
  verifyCapabilities(credentials: BuyinCredentials): Promise<BuyinCapabilities>;
  refreshCredentials(credentials: BuyinCredentials): Promise<BuyinExchangeResult>;
  revokeAuthorization(credentials: BuyinCredentials): Promise<void>;
}

type ConnectorConfig = { baseUrl: string; apiKey: string; timeoutMs: number };

function connectorConfig(): ConnectorConfig {
  if (process.env.BUYIN_OFFICIAL_AUTH_ENABLED?.trim().toLowerCase() !== 'true') {
    throw new Error('BUYIN_OFFICIAL_AUTH_DISABLED');
  }
  const baseUrl = process.env.BUYIN_CONNECTOR_BASE_URL?.trim().replace(/\/$/, '') ?? '';
  const apiKey = process.env.BUYIN_CONNECTOR_API_KEY?.trim() ?? '';
  if (!baseUrl || !apiKey) throw new Error('BUYIN_CONNECTOR_NOT_CONFIGURED');
  const parsed = new URL(baseUrl);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash
    || (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:')) {
    throw new Error('BUYIN_CONNECTOR_URL_INVALID');
  }
  const configuredTimeout = Number(process.env.BUYIN_CONNECTOR_TIMEOUT_MS);
  return { baseUrl, apiKey, timeoutMs: Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 30_000 };
}

async function connectorRequest<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const config = connectorConfig();
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.min(config.timeoutMs, 60_000)),
      redirect: 'error',
    });
  } catch {
    throw new Error('BUYIN_CONNECTOR_UNAVAILABLE');
  }
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new Error('BUYIN_CONNECTOR_RESPONSE_INVALID'); }
  if (!response.ok) throw new Error(`BUYIN_CONNECTOR_REJECTED_${response.status}`);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('BUYIN_CONNECTOR_RESPONSE_INVALID');
  if ('error' in payload && payload.error || 'success' in payload && payload.success === false) throw new Error('BUYIN_CONNECTOR_RESPONSE_INVALID');
  return payload as T;
}

function text(value: unknown, code: string, maximum = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new Error(code);
  return value.trim();
}

function optionalTimestamp(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(value)
    || !Number.isFinite(Date.parse(value))) throw new Error('BUYIN_CONNECTOR_RESPONSE_INVALID');
  return new Date(value).toISOString();
}

function exchangeResult(payload: Record<string, unknown>): BuyinExchangeResult {
  const subject = payload.subject;
  const credentials = payload.credentials;
  if (!subject || typeof subject !== 'object' || Array.isArray(subject)
    || !credentials || typeof credentials !== 'object' || Array.isArray(credentials) || !Object.keys(credentials).length) {
    throw new Error('BUYIN_CONNECTOR_RESPONSE_INVALID');
  }
  const input = subject as Record<string, unknown>;
  return {
    credentials: credentials as BuyinCredentials,
    subject: {
      type: text(input.type, 'BUYIN_SUBJECT_INVALID', 64),
      id: text(input.id, 'BUYIN_SUBJECT_INVALID', 256),
      displayName: text(input.displayName, 'BUYIN_SUBJECT_INVALID', 200),
    },
    accessTokenExpiresAt: optionalTimestamp(payload.accessTokenExpiresAt),
    refreshTokenExpiresAt: optionalTimestamp(payload.refreshTokenExpiresAt),
  };
}

function capabilities(payload: Record<string, unknown>): BuyinCapabilities {
  return {
    productSearch: payload.productSearch === true,
    productDetail: payload.productDetail === true,
    sku: payload.sku === true,
    popularVideos: false,
  };
}

export const buyinSelectedAllianceAdapter: BuyinSelectedAllianceAdapter = {
  async buildAuthorizationUrl(input) {
    const result = await connectorRequest<{ authorizationUrl?: unknown }>('/v1/authorization-url', input);
    const authorizationUrl = text(result.authorizationUrl, 'BUYIN_AUTHORIZATION_URL_INVALID', 4096);
    const parsed = new URL(authorizationUrl);
    const allowedHosts = (process.env.BUYIN_AUTHORIZATION_ALLOWED_HOSTS ?? '').split(',').map(host => host.trim()).filter(Boolean);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash
      || !allowedHosts.includes(parsed.host) || parsed.searchParams.get('state') !== input.state) throw new Error('BUYIN_AUTHORIZATION_URL_INVALID');
    return authorizationUrl;
  },
  async exchangeAuthorizationCode(input) {
    return exchangeResult(await connectorRequest<Record<string, unknown>>('/v1/authorization/exchange', input));
  },
  async verifyCapabilities(credentials) {
    return capabilities(await connectorRequest<Record<string, unknown>>('/v1/authorization/verify', { credentials }));
  },
  async refreshCredentials(credentials) {
    return exchangeResult(await connectorRequest<Record<string, unknown>>('/v1/authorization/refresh', { credentials }));
  },
  async revokeAuthorization(credentials) {
    await connectorRequest<Record<string, unknown>>('/v1/authorization/revoke', { credentials });
  },
};
