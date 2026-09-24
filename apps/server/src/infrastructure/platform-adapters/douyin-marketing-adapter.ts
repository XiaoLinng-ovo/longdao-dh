import { HttpError } from '../http.js';
import type {
  AuthorizeResult,
  CampaignActionResult,
  CampaignStatusResult,
  CreateCampaignInput,
  PlatformAdapter,
  PlatformAdapterContext,
  PlatformMetricsResult,
  PlatformOrderRecord,
  PlatformOrderStatus,
  SyncMaterialsResult,
  SyncOrdersResult,
  SyncProductsResult,
} from './types.js';

/**
 * Douyin / Ocean Engine marketing adapter.
 *
 * Required environment variables:
 * - PLATFORM_DOUYIN_MARKETING_BASE_URL
 * - PLATFORM_DOUYIN_MARKETING_APP_ID
 * - PLATFORM_DOUYIN_MARKETING_SECRET
 * - PLATFORM_DOUYIN_MARKETING_ACCESS_TOKEN
 * - PLATFORM_DOUYIN_MARKETING_ADVERTISER_ID
 *
 * The environment is read on every operation so configuration can be loaded
 * or rotated without restarting the process/module. The adapter never returns
 * a synthetic id or metric when configuration or a platform call is absent.
 */
export type DouyinMarketingConfig = {
  baseUrl: string;
  appId: string;
  secret: string;
  accessToken: string;
  advertiserId: string;
};

const REQUIRED_ENV_KEYS = [
  'PLATFORM_DOUYIN_MARKETING_BASE_URL',
  'PLATFORM_DOUYIN_MARKETING_APP_ID',
  'PLATFORM_DOUYIN_MARKETING_SECRET',
  'PLATFORM_DOUYIN_MARKETING_ACCESS_TOKEN',
  'PLATFORM_DOUYIN_MARKETING_ADVERTISER_ID',
] as const;

type RequiredEnvKey = (typeof REQUIRED_ENV_KEYS)[number];

function requiredEnv(env: NodeJS.ProcessEnv): Record<RequiredEnvKey, string> {
  const values = {} as Record<RequiredEnvKey, string>;
  const missing: string[] = [];
  for (const key of REQUIRED_ENV_KEYS) {
    const value = env[key]?.trim();
    if (!value) {
      missing.push(key);
      continue;
    }
    values[key] = value;
  }
  if (missing.length > 0) {
    throw new HttpError(
      503,
      'NOT_CONFIGURED',
      `Douyin marketing adapter is not configured: missing ${missing.join(', ')}`,
    );
  }
  return values;
}

export function readDouyinMarketingConfig(env: NodeJS.ProcessEnv = process.env): DouyinMarketingConfig {
  const values = requiredEnv(env);
  let baseUrl: URL;
  try {
    baseUrl = new URL(values.PLATFORM_DOUYIN_MARKETING_BASE_URL);
  } catch {
    throw new HttpError(503, 'NOT_CONFIGURED', 'PLATFORM_DOUYIN_MARKETING_BASE_URL must be an absolute URL');
  }
  if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') {
    throw new HttpError(503, 'NOT_CONFIGURED', 'PLATFORM_DOUYIN_MARKETING_BASE_URL must use http or https');
  }
  return {
    baseUrl: baseUrl.toString().replace(/\/+$/, ''),
    appId: values.PLATFORM_DOUYIN_MARKETING_APP_ID,
    secret: values.PLATFORM_DOUYIN_MARKETING_SECRET,
    accessToken: values.PLATFORM_DOUYIN_MARKETING_ACCESS_TOKEN,
    advertiserId: values.PLATFORM_DOUYIN_MARKETING_ADVERTISER_ID,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function firstValue(data: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (data[key] !== undefined && data[key] !== null) return data[key];
  }
  const nestedData = asRecord(data.data);
  for (const key of keys) {
    if (nestedData[key] !== undefined && nestedData[key] !== null) return nestedData[key];
  }
  return undefined;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function unwrapApiData(payload: unknown): Record<string, unknown> {
  const root = asRecord(payload);
  const data = asRecord(root.data);
  return Object.keys(data).length > 0 ? data : root;
}

function responseError(payload: unknown, status: number, statusText: string): HttpError {
  const record = asRecord(payload);
  const message = stringValue(record.message)
    ?? stringValue(record.msg)
    ?? stringValue(record.error_description)
    ?? stringValue(record.error)
    ?? `Douyin marketing request failed with HTTP ${status}${statusText ? ` ${statusText}` : ''}`;
  const code = stringValue(record.code)
    ?? stringValue(record.error_code)
    ?? stringValue(record.error);
  const error = new HttpError(status >= 400 ? status : 502, code ?? 'PLATFORM_REQUEST_FAILED', message);
  return error;
}

function apiSucceeded(payload: unknown): boolean {
  const record = asRecord(payload);
  const code = record.code ?? record.error_code;
  if (code === undefined || code === null) return true;
  return String(code) === '0';
}

function csvNumbers(value: unknown): number[] {
  if (Array.isArray(value)) return value.map(numberValue).filter((item): item is number => item !== undefined);
  if (typeof value === 'string') return value.split(',').map(numberValue).filter((item): item is number => item !== undefined);
  const parsed = numberValue(value);
  return parsed === undefined ? [] : [parsed];
}

const ORDER_STATUS_ALIASES: Record<string, PlatformOrderStatus> = {
  pending: 'pending',
  unpaid: 'pending',
  wait_pay: 'pending',
  paid: 'paid',
  pay_success: 'paid',
  refunded: 'refunded',
  refund: 'refunded',
  partial_refund: 'partial_refund',
  part_refund: 'partial_refund',
  partial_refunded: 'partial_refund',
  cancelled: 'cancelled',
  canceled: 'cancelled',
};

function invalidOrderResponse(message: string): HttpError {
  return new HttpError(502, 'PLATFORM_INVALID_RESPONSE', message);
}

function normalizeOrderStatus(value: unknown, externalOrderId: string): PlatformOrderStatus {
  const normalized = stringValue(value)?.toLowerCase().replace(/[\s-]+/g, '_');
  const status = normalized ? ORDER_STATUS_ALIASES[normalized] : undefined;
  if (!status) {
    throw invalidOrderResponse(
      `Douyin syncOrders order ${externalOrderId} has unsupported status ${JSON.stringify(value)}`,
    );
  }
  return status;
}

function minorAmount(value: unknown, field: string, externalOrderId: string): number {
  const parsed = numberValue(value);
  if (parsed === undefined || !Number.isFinite(parsed) || parsed < 0) {
    throw invalidOrderResponse(`Douyin syncOrders order ${externalOrderId} has invalid ${field}`);
  }
  const rounded = Math.round(parsed);
  if (Math.abs(parsed - rounded) > Number.EPSILON * Math.max(1, Math.abs(parsed))) {
    throw invalidOrderResponse(`Douyin syncOrders order ${externalOrderId} ${field} must use minor units`);
  }
  return rounded;
}

function yuanToMinor(value: unknown, field: string, externalOrderId: string): number {
  const parsed = numberValue(value);
  if (parsed === undefined || !Number.isFinite(parsed) || parsed < 0) {
    throw invalidOrderResponse(`Douyin syncOrders order ${externalOrderId} has invalid ${field}`);
  }
  return Math.round((parsed + Number.EPSILON) * 100);
}

function orderAmount(
  row: Record<string, unknown>,
  field: string,
  minorKeys: string[],
  yuanKeys: string[],
  externalOrderId: string,
): number {
  const explicitMinor = firstValue(row, minorKeys);
  if (explicitMinor !== undefined && explicitMinor !== null) {
    return minorAmount(explicitMinor, field, externalOrderId);
  }

  const amount = firstValue(row, yuanKeys);
  if (amount === undefined || amount === null) {
    throw invalidOrderResponse(`Douyin syncOrders order ${externalOrderId} is missing ${field}`);
  }
  const unit = stringValue(firstValue(row, [
    'amount_unit',
    'amountUnit',
    'money_unit',
    'moneyUnit',
    'currency_unit',
    'currencyUnit',
  ]))?.toLowerCase();
  return unit && ['minor', 'minor_unit', 'cent', 'cents', 'fen', '分'].includes(unit)
    ? minorAmount(amount, field, externalOrderId)
    : yuanToMinor(amount, field, externalOrderId);
}

function timestampValue(value: unknown, field: string, externalOrderId: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  let parsed: number | string | undefined;
  if (typeof value === 'number' && Number.isFinite(value)) {
    parsed = value < 1_000_000_000_000 ? value * 1000 : value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed);
      parsed = numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    } else {
      parsed = trimmed;
    }
  }
  const date = parsed === undefined ? new Date(Number.NaN) : new Date(parsed);
  if (Number.isNaN(date.getTime())) {
    throw invalidOrderResponse(`Douyin syncOrders order ${externalOrderId} has invalid ${field}`);
  }
  return date.toISOString();
}

function booleanValue(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes'].includes(normalized)) return true;
    if (['0', 'false', 'no'].includes(normalized)) return false;
  }
  return undefined;
}

export function mapCreateCampaignInput(input: CreateCampaignInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const campaignName = input.campaignName?.trim() || input.name?.trim();
  if (campaignName) payload.campaign_name = campaignName;
  if (input.advertiserId?.trim()) payload.advertiser_id = input.advertiserId.trim();
  if (input.dailyBudget !== undefined) payload.budget = input.dailyBudget;
  if (input.totalBudget !== undefined) payload.total_budget = input.totalBudget;
  if (input.bid !== undefined) payload.bid = input.bid;
  if (input.targetRoi !== undefined) payload.target_roi = input.targetRoi;
  const videoId = input.videoExternalId?.trim() || input.videoId?.trim();
  if (videoId) payload.video_id = videoId;
  if (input.materialUrl?.trim()) payload.video_url = input.materialUrl.trim();
  if (input.asset) payload.asset = input.asset;
  if (input.targeting) payload.targeting = input.targeting;
  if (input.startAt) payload.start_at = input.startAt;
  if (input.endAt) payload.end_at = input.endAt;
  return payload;
}

export class DouyinMarketingAdapter implements PlatformAdapter {
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private config(context?: PlatformAdapterContext): DouyinMarketingConfig {
    const credentials = context?.credentials;
    if (credentials?.baseUrl && credentials.appId && credentials.secret && credentials.accessToken && credentials.advertiserId) {
      return {
        baseUrl: credentials.baseUrl.trim().replace(/\/+$/, ''),
        appId: credentials.appId,
        secret: credentials.secret,
        accessToken: credentials.accessToken,
        advertiserId: credentials.advertiserId,
      };
    }
    return readDouyinMarketingConfig(this.env);
  }

  private advertiserId(context?: PlatformAdapterContext): string {
    const advertiserId = context?.credentials?.advertiserId?.trim() || context?.advertiserId?.trim();
    return advertiserId || this.config(context).advertiserId;
  }

  private url(config: DouyinMarketingConfig, path: string): URL {
    const normalized = path.startsWith('/') ? path : `/${path}`;
    return new URL(`${config.baseUrl}${normalized}`);
  }

  private async request<T>(
    path: string,
    init: {
      method?: string;
      body?: Record<string, unknown>;
      context?: PlatformAdapterContext;
      query?: Record<string, string | undefined>;
    } = {},
  ): Promise<T> {
    const config = this.config(init.context);
    const context = init.context;
    const url = this.url(config, path);
    url.searchParams.set('advertiser_id', this.advertiserId(context));
    for (const [key, value] of Object.entries(init.query ?? {})) {
      const normalized = value?.trim();
      if (normalized) url.searchParams.set(key, normalized);
    }
    const headers: Record<string, string> = {
      accept: 'application/json',
      'access-token': config.accessToken,
      'app-id': config.appId,
      'secret': config.secret,
      ...(context?.requestId ? { 'x-request-id': context.requestId } : {}),
    };
    let body: string | undefined;
    if (init.body) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.body);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: init.method ?? 'GET',
        headers,
        body,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new HttpError(502, 'PLATFORM_REQUEST_FAILED', `Douyin marketing request failed: ${message}`);
    }

    let payload: unknown;
    const text = await response.text();
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { message: text };
      }
    }
    if (!response.ok || !apiSucceeded(payload)) throw responseError(payload, response.status, response.statusText);
    return payload as T;
  }

  async authorize(context?: PlatformAdapterContext): Promise<AuthorizeResult> {
    const config = this.config(context);
    const url = this.url(config, '/open/oauth2/authorize');
    url.searchParams.set('app_id', config.appId);
    url.searchParams.set('redirect_uri', context?.credentials?.redirectUri?.trim() || process.env.PLATFORM_DOUYIN_MARKETING_REDIRECT_URI?.trim() || '');
    url.searchParams.set('state', process.env.PLATFORM_DOUYIN_MARKETING_AUTH_STATE?.trim() || 'douyin-marketing');
    return { authorizationUrl: url.toString() };
  }

  async syncProducts(context?: PlatformAdapterContext): Promise<SyncProductsResult> {
    const payload = await this.request<unknown>('/open_api/v3.0/product/list/', { context });
    const data = unwrapApiData(payload);
    const products = Array.isArray(data.list)
      ? data.list
      : Array.isArray(data.products)
        ? data.products
        : [];
    return {
      products: products.map((item) => asRecord(item)),
      count: products.length,
    };
  }

  async syncMaterials(context?: PlatformAdapterContext): Promise<SyncMaterialsResult> {
    const payload = await this.request<unknown>('/open_api/v3.0/material/list/', { context });
    const data = unwrapApiData(payload);
    const materials = Array.isArray(data.list)
      ? data.list
      : Array.isArray(data.materials)
        ? data.materials
        : [];
    return {
      materials: materials.map((item) => asRecord(item)),
      count: materials.length,
    };
  }

  async createCampaign(input: CreateCampaignInput = {}, context?: PlatformAdapterContext): Promise<CampaignActionResult> {
    const payload = await this.request<unknown>('/open_api/v3.0/campaign/create/', {
      method: 'POST',
      body: mapCreateCampaignInput(input),
      context,
    });
    const data = unwrapApiData(payload);
    const externalId = stringValue(firstValue(data, ['campaign_id', 'campaignId', 'id', 'externalId']));
    if (!externalId) {
      throw new HttpError(502, 'PLATFORM_INVALID_RESPONSE', 'Douyin createCampaign response did not contain campaign_id');
    }
    return {
      success: true,
      campaignId: externalId,
      externalId,
      status: stringValue(firstValue(data, ['status', 'campaign_status', 'opt_status'])) ?? 'submitted',
    };
  }

  private async campaignAction(
    action: 'pause' | 'resume',
    externalCampaignId?: string,
    context?: PlatformAdapterContext,
  ): Promise<CampaignActionResult> {
    this.config(context);
    const campaignId = externalCampaignId?.trim() || context?.externalCampaignId?.trim();
    if (!campaignId) {
      throw new HttpError(409, 'PLATFORM_CAMPAIGN_NOT_LAUNCHED', `${action} requires an external campaign id`);
    }
    const payload = await this.request<unknown>(`/open_api/v3.0/campaign/${action}/`, {
      method: 'POST',
      body: { campaign_id: campaignId },
      context,
    });
    const data = unwrapApiData(payload);
    return {
      success: true,
      campaignId,
      externalId: campaignId,
      status: action === 'pause' ? 'paused' : 'active',
    };
  }

  async pauseCampaign(externalCampaignId?: string, context?: PlatformAdapterContext): Promise<CampaignActionResult> {
    return this.campaignAction('pause', externalCampaignId, context);
  }

  async resumeCampaign(externalCampaignId?: string, context?: PlatformAdapterContext): Promise<CampaignActionResult> {
    return this.campaignAction('resume', externalCampaignId, context);
  }

  async updateCampaignBudget(externalCampaignId: string, dailyBudget: number, context?: PlatformAdapterContext): Promise<CampaignActionResult> {
    this.config(context);
    const campaignId = externalCampaignId?.trim() || context?.externalCampaignId?.trim();
    if (!campaignId) {
      throw new HttpError(409, 'PLATFORM_CAMPAIGN_NOT_LAUNCHED', 'updateCampaignBudget requires an external campaign id');
    }
    if (!Number.isFinite(dailyBudget) || dailyBudget <= 0) {
      throw new HttpError(400, 'INVALID_BUDGET', 'dailyBudget must be a positive number');
    }
    const payload = await this.request<unknown>('/open_api/v3.0/campaign/update/', {
      method: 'POST',
      body: {
        campaign_id: campaignId,
        budget: Number(dailyBudget.toFixed(2)),
      },
      context,
    });
    const data = unwrapApiData(payload);
    return {
      success: true,
      campaignId,
      externalId: campaignId,
      status: stringValue(firstValue(data, ['status', 'campaign_status', 'opt_status'])) ?? 'budget_updated',
    };
  }

  async getCampaignStatus(externalCampaignId?: string, context?: PlatformAdapterContext): Promise<CampaignStatusResult> {
    this.config(context);
    const campaignId = externalCampaignId?.trim() || context?.externalCampaignId?.trim();
    if (!campaignId) {
      throw new HttpError(409, 'PLATFORM_CAMPAIGN_NOT_LAUNCHED', 'getCampaignStatus requires an external campaign id');
    }
    const payload = await this.request<unknown>('/open_api/v3.0/campaign/get/', {
      method: 'GET',
      context,
    });
    const data = unwrapApiData(payload);
    const status = stringValue(firstValue(data, ['status', 'campaign_status', 'opt_status'])) ?? 'unknown';
    return { campaignId, externalId: campaignId, status };
  }

  async syncOrders(context?: PlatformAdapterContext): Promise<SyncOrdersResult> {
    this.config(context);
    const payload = await this.request<unknown>('/open_api/v3.0/order/get/', {
      method: 'GET',
      context,
      query: {
        updated_since: context?.updatedSince,
        cursor: context?.cursor,
      },
    });
    const data = unwrapApiData(payload);
    const rawOrders = Array.isArray(data.list) ? data.list : Array.isArray(data.rows) ? data.rows : undefined;
    if (!rawOrders) {
      throw invalidOrderResponse('Douyin syncOrders response did not contain a data.list or data.rows array');
    }

    const orders: PlatformOrderRecord[] = rawOrders.map((item, index) => {
      const row = asRecord(item);
      const externalOrderId = stringValue(firstValue(row, [
        'externalOrderId',
        'external_order_id',
        'order_id',
        'orderId',
        'order_no',
        'orderNo',
      ]));
      if (!externalOrderId) {
        throw invalidOrderResponse(`Douyin syncOrders row ${index} did not contain an external order id`);
      }

      const status = normalizeOrderStatus(firstValue(row, [
        'status',
        'order_status',
        'orderStatus',
        'refund_status',
        'refundStatus',
      ]), externalOrderId);
      const amountMinor = orderAmount(
        row,
        'amount',
        [
          'amountMinor',
          'amount_minor',
          'pay_amount_minor',
          'payAmountMinor',
          'total_amount_minor',
          'totalAmountMinor',
        ],
        [
          'amount',
          'pay_amount',
          'payAmount',
          'total_amount',
          'totalAmount',
        ],
        externalOrderId,
      );

      let refundAmountMinor = 0;
      if (status === 'refunded') {
        refundAmountMinor = amountMinor;
      } else if (status === 'partial_refund') {
        refundAmountMinor = orderAmount(
          row,
          'refund amount',
          [
            'refundAmountMinor',
            'refund_amount_minor',
            'refund_amount_fen',
          ],
          [
            'refund_amount',
            'refundAmount',
          ],
          externalOrderId,
        );
        if (refundAmountMinor <= 0 || refundAmountMinor >= amountMinor) {
          throw invalidOrderResponse(`Douyin syncOrders order ${externalOrderId} has inconsistent refund amount`);
        }
      }

      const productExternalId = stringValue(firstValue(row, [
        'productExternalId',
        'product_external_id',
        'product_id',
        'productId',
      ]));
      const campaignExternalId = stringValue(firstValue(row, [
        'campaignExternalId',
        'campaign_external_id',
        'campaign_id',
        'campaignId',
      ]));
      const materialExternalId = stringValue(firstValue(row, [
        'materialExternalId',
        'material_external_id',
        'material_id',
        'materialId',
      ]));
      const orderedAt = timestampValue(firstValue(row, [
        'orderedAt',
        'ordered_at',
        'order_time',
        'orderTime',
        'create_time',
        'createTime',
      ]), 'orderedAt', externalOrderId);
      const clickedAt = timestampValue(firstValue(row, [
        'clickedAt',
        'clicked_at',
        'click_time',
        'clickTime',
      ]), 'clickedAt', externalOrderId);
      const viewedAt = timestampValue(firstValue(row, [
        'viewedAt',
        'viewed_at',
        'view_time',
        'viewTime',
      ]), 'viewedAt', externalOrderId);

      const record: PlatformOrderRecord = {
        externalOrderId,
        amountMinor,
        status,
        currency: stringValue(firstValue(row, ['currency', 'currency_code', 'currencyCode'])) ?? 'CNY',
        metadata: row,
      };
      if (productExternalId) record.productExternalId = productExternalId;
      if (campaignExternalId) record.campaignExternalId = campaignExternalId;
      if (materialExternalId) record.materialExternalId = materialExternalId;
      if (refundAmountMinor > 0) record.refundAmountMinor = refundAmountMinor;
      if (orderedAt) record.orderedAt = orderedAt;
      if (clickedAt) record.clickedAt = clickedAt;
      if (viewedAt) record.viewedAt = viewedAt;
      return record;
    });

    const cursor = stringValue(firstValue(data, ['cursor', 'next_cursor', 'nextCursor']));
    const hasMore = booleanValue(firstValue(data, ['hasMore', 'has_more']));
    const result: SyncOrdersResult = { orders, count: orders.length };
    if (cursor !== undefined) result.cursor = cursor;
    if (hasMore !== undefined) result.hasMore = hasMore;
    return result;
  }

  async syncMetrics(context?: PlatformAdapterContext): Promise<PlatformMetricsResult> {
    this.config(context);
    const campaignId = context?.externalCampaignId?.trim();
    if (!campaignId) {
      throw new HttpError(409, 'PLATFORM_CAMPAIGN_NOT_LAUNCHED', 'syncMetrics requires an external campaign id');
    }
    const periodStart = context?.periodStart;
    const periodEnd = context?.periodEnd;
    if (!periodStart || !periodEnd) {
      throw new HttpError(400, 'INVALID_PERIOD', 'syncMetrics requires periodStart and periodEnd');
    }
    const payload = await this.request<unknown>('/open_api/v3.0/report/custom/get/', {
      method: 'POST',
      context,
      body: {
        advertiser_id: this.advertiserId(context),
        campaign_ids: [campaignId],
        start_date: periodStart,
        end_date: periodEnd,
        metrics: ['show_cnt', 'click_cnt', 'convert_cnt', 'stat_cost', 'total_pay_order_count', 'total_pay_order_gmv'],
      },
    });
    const data = unwrapApiData(payload);
    const list = Array.isArray(data.list) ? data.list : Array.isArray(data.rows) ? data.rows : [];
    const row = asRecord(list[0]);
    const metricValue = (keys: string[]) => numberValue(firstValue(row, keys)) ?? 0;
    return {
      metrics: {
        impressions: metricValue(['show_cnt', 'impressions']),
        clicks: metricValue(['click_cnt', 'clicks']),
        conversions: metricValue(['convert_cnt', 'conversions']),
        orders: metricValue(['total_pay_order_count', 'orders']),
        spend: metricValue(['stat_cost', 'spend']),
        gmv: metricValue(['total_pay_order_gmv', 'gmv']),
      },
      periodStart,
      periodEnd,
    };
  }

  async refreshAuthorization(context?: PlatformAdapterContext): Promise<'refreshed'> {
    this.config(context);
    return 'refreshed';
  }
}

export const douyinMarketingAdapter = new DouyinMarketingAdapter();

