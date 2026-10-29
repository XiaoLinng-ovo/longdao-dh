import { apiBaseUrl } from './api-config';

export type BillingProduct = { id: string; name: string; priceFen: number; credits: number; planCode: string | null; durationDays: number; enabled?: boolean };
export type BillingRate = { service: string; name: string; credits: number; version: number };
export type BillingOrder = { id: string; snapshot: BillingProduct; status: string; createdAt: string; reviewNote?: string; workspaceId?: string; customerName?: string };
export type BillingReservation = { id: string; taskId: string; taskType: string; status: string; maxCredits: number; settledCredits: number; createdAt: string };
export type BillingSummary = {
  freeGeneration?: boolean;
  videoAllowance?: null | { limit: number; used: number; reserved: number; remaining: number; durationSeconds: number; enabled: boolean };
  account: null | { organizationId: string; ownerUserId: string; planName: string; planCode: string; subscriptionUntil: string; status: string; concurrencyLimit: number };
  isPlatformOperator: boolean; canPurchase: boolean; products: BillingProduct[]; rates: BillingRate[];
  balances: Array<{ kind: string; available: number; reserved: number; consumed: number }>;
  ledger: Array<{ id: string; type: string; availableDelta: number; reservedDelta: number; consumedDelta: number; taskId: string | null; note: string; createdAt: string }>;
  orders: BillingOrder[]; reservations: BillingReservation[];
};
export type BillingCustomer = { workspaceId: string; organizationId: string; organizationName: string; name: string;
  ownerEmail: string | null; planCode: string | null; status: string | null; subscriptionUntil: string | null; available: number };
export type PlatformBilling = { customers: BillingCustomer[]; products: BillingProduct[]; orders: BillingOrder[]; rates: BillingRate[];
  plans: Array<{ code: string; name: string; concurrencyLimit: number }>;
  pending: Array<{ id: string; taskId: string; customerName: string; maxCredits: number; taskStatus: string; errorCode: string }>;
};

export async function billingRequest<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const headers = new Headers();
  if (body !== undefined) headers.set('content-type', 'application/json');
  const csrf = document.cookie.split(';').map(x => x.trim()).find(x => x.startsWith('ld_csrf='));
  if (csrf && body !== undefined) headers.set('x-csrf-token', decodeURIComponent(csrf.slice(8)));
  const response = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/v1/${path}`, {
    credentials: 'include', method: body === undefined ? 'GET' : method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json() as { data: T; error: { message?: string; code?: string } | null };
  if (!response.ok || result.error) throw new Error(result.error?.message ?? result.error?.code ?? `请求失败（${response.status}）`);
  return result.data;
}
export const billingApi = {
  summary: () => billingRequest<BillingSummary>('billing'),
  platform: () => billingRequest<PlatformBilling>('platform-billing'),
  order: (productId: string, idempotencyKey: string) => billingRequest<{ id: string; status: string }>('billing/orders', { productId, idempotencyKey }),
};
export function money(fen: number) { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(fen / 100); }
export function dateTime(value: string | null) { return value ? new Date(value).toLocaleString('zh-CN') : '-'; }
export const billingStatus: Record<string, string> = { pending: '待核对', reserved: '预占中', settled: '已结算', released: '已释放', approved: '已开通', rejected: '已驳回', active: '正常', suspended: '已停用' };
