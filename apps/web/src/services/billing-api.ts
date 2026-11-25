import { apiBaseUrl } from './api-config';
import {captureRequestIdentity,type RequestIdentity} from './request-identity';

export type BillingProduct = { id: string; name: string; priceFen: number; credits: number; planCode: string | null; durationDays: number; enabled?: boolean };
export type BillingRate = { service: string; name: string; credits: number; version: number };
export type BillingOrder = { id: string; snapshot: BillingProduct; status: string; createdAt: string; reviewNote?: string; workspaceId?: string; customerName?: string };
export type PaymentOrder = BillingOrder & { paymentChannel: 'manual' | 'alipay'; organizationId: string;
  paymentId: string | null; merchantOrderNo: string | null; tradeNo: string | null; paymentStatus: string | null;
  fulfillment: string | null; environment: string | null; expiresAt: string | null; paidAt: string | null; paymentError: string | null;
  refundId: string | null; refundStatus: string | null; refundError: string | null; refundReason: string | null; refundAmountFen: number | null };
export type PaymentOptions = { enabled: boolean; environment: string | null };
export type AlipayConfigStatus = { activeVersion: string | null; enabled: boolean; revision: number; managed: boolean;
  vaultReady: boolean; environment: string; availability: PaymentOptions;
  versions: Array<{ id: string; version: string; createdAt: string }> };
export type AlipayConfigInput = { environment: 'production' | 'sandbox'; appId: string; sellerId: string;
  notifyUrl: string; returnUrl: string; keyType: 'PKCS1' | 'PKCS8'; mode: 'public-key' | 'certificate';
  privateKey: string; alipayPublicKey?: string; appCert?: string; alipayPublicCert?: string; alipayRootCert?: string };
export type PaymentOrderPage = { items: PaymentOrder[]; total: number; pageInfo: { page: number; totalPages: number; hasNextPage: boolean; hasPreviousPage: boolean } };
export type PaymentOperations = PaymentOrderPage & { options: PaymentOptions; versions: Array<{ version: string; environment: string }>;
  errors: Array<{ id: string; paymentId: string | null; stage: string; errorCode: string; createdAt: string }>;
  reconciliations: Array<{ id: string; configVersion: string; billDate: string; status: string; lastError: string | null; updatedAt: string;
    summary: { rows?: number; paymentFen?: number; refundFen?: number; feeFen?: number }; differences: Array<Record<string, unknown>> }> };
export type BillingReservation = { id: string; taskId: string; taskType: string; status: string; maxCredits: number; settledCredits: number; createdAt: string };
export type BillingSummary = {
  scope?: 'personal';
  subscription?: null | { planCode:'all_features';planName:string;subscriptionUntil:string;status:string;active:boolean };
  usage?: Array<{id:string;taskId:string;taskType:string;status:string;createdAt:string}>;
  freeGeneration?: boolean;
  paymentOptions?: PaymentOptions;
  videoAllowance?: null | { limit: number; used: number; reserved: number; remaining: number; durationSeconds: number; enabled: boolean };
  account: null | { organizationId: string; ownerUserId: string; planName: string; planCode: string; subscriptionUntil: string; status: string; concurrencyLimit: number };
  isPlatformOperator: boolean; canPurchase: boolean; products: BillingProduct[]; rates: BillingRate[];
  balances: Array<{ kind: string; available: number; reserved: number; consumed: number; refundHeld?: number; revoked?: number }>;
  ledger: Array<{ id: string; type: string; availableDelta: number; reservedDelta: number; consumedDelta: number; refundHeldDelta?: number; revokedDelta?: number; taskId: string | null; note: string; createdAt: string }>;
  orders: BillingOrder[]; reservations: BillingReservation[];
};
export type BillingCustomer = { workspaceId: string; organizationId: string; organizationName: string; name: string;
  ownerEmail: string | null; planCode: string | null; status: string | null; subscriptionUntil: string | null; available: number };
export type PlatformBilling = { customers: BillingCustomer[]; products: BillingProduct[]; orders: BillingOrder[]; rates: BillingRate[];
  plans: Array<{ code: string; name: string; concurrencyLimit: number }>;
  pending: Array<{ id: string; taskId: string; customerName: string; maxCredits: number; taskStatus: string; errorCode: string }>;
};

export class BillingRequestError extends Error {
  constructor(message: string, public status?: number, public code?: string, public requestId?: string) { super(message); this.name = 'BillingRequestError'; }
}

export async function billingRequest<T>(path: string, body?: unknown, method = 'POST', options?: { timeoutMs?: number; identity?:RequestIdentity }): Promise<T> {
  const context=captureRequestIdentity(options?.identity);
  const headers = new Headers();
  if(context.identity){
    headers.set('x-expected-user-id',context.identity.userId);
    headers.set('x-expected-workspace-id',context.identity.workspaceId??'none');
  }
  if (body !== undefined) headers.set('content-type', 'application/json');
  const csrf = document.cookie.split(';').map(x => x.trim()).find(x => x.startsWith('ld_csrf='));
  if (csrf && body !== undefined) headers.set('x-csrf-token', decodeURIComponent(csrf.slice(8)));
  const controller = options?.timeoutMs ? new AbortController() : undefined;
  const timer = controller ? window.setTimeout(() => controller.abort(), options!.timeoutMs) : undefined;
  try {
    let response: Response;
    try {
      response = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/${path}`, {
        credentials: 'include', method: body === undefined ? 'GET' : method, headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch {
      throw new BillingRequestError(controller?.signal.aborted ? '请求超时，保存结果尚未确认，请检查连接后重试' : '网络连接中断，请检查网络后重试', undefined, controller?.signal.aborted ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR');
    }
    const requestId = response.headers.get('x-request-id') ?? undefined;
    let result: { data: T; error: { message?: string; code?: string } | null; requestId?: string };
    try { result = await response.json(); }
    catch (cause) {
      if (controller?.signal.aborted) throw new BillingRequestError('请求超时，保存结果尚未确认，请检查连接后重试', response.status, 'REQUEST_TIMEOUT', requestId);
      if (cause instanceof TypeError) throw new BillingRequestError('网络连接中断，请检查网络后重试', response.status, 'NETWORK_ERROR', requestId);
      throw new BillingRequestError('服务器返回了无法读取的响应，请稍后重试', response.status, 'INVALID_RESPONSE', requestId);
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new BillingRequestError('服务器返回了无法读取的响应，请稍后重试', response.status, 'INVALID_RESPONSE', requestId);
    if (!response.ok || result.error) throw new BillingRequestError(result.error?.message ?? result.error?.code ?? `请求失败（${response.status}）`, response.status, result.error?.code, result.requestId ?? requestId);
    context.assertCurrent();
    return result.data;
  } finally { if (timer !== undefined) window.clearTimeout(timer); }
}
export const billingApi = {
  alipayConfig: () => billingRequest<AlipayConfigStatus>('platform-billing/alipay-config/'),
  summary: () => billingRequest<BillingSummary>('billing'),
  platform: () => billingRequest<PlatformBilling>('platform-billing'),
  order: (productId: string, idempotencyKey: string) => billingRequest<{ id: string; status: string }>('billing/orders', { productId, idempotencyKey }),
  orders: (page: number) => billingRequest<PaymentOrderPage>(`billing/orders?page=${page}&pageSize=20`),
  payments: (page: number) => billingRequest<PaymentOperations>(`platform-billing/payments?page=${page}&pageSize=20`),
  checkout: (orderId: string) => billingRequest<{ url: string; environment: string }>(`billing/orders/${orderId}/pay`, {}),
};
export function money(fen: number) { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(fen / 100); }
export function dateTime(value: string | null) { return value ? new Date(value).toLocaleString('zh-CN') : '-'; }
export const billingStatus: Record<string, string> = { pending: '待核对', reserved: '预占中', settled: '已结算', released: '已释放', approved: '已开通', rejected: '已驳回', active: '正常', suspended: '已停用' };
