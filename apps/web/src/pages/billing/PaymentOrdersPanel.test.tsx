import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentOrdersPanel, paymentLabel } from './PaymentOrdersPanel';
import { billingApi, billingRequest, type PaymentOrder, type PaymentOrderPage, type PaymentOperations } from '../../services/billing-api';

vi.mock('../../features/auth/auth-session', () => ({ useAuthSession: () => ({ session: { id: 'customer', workspaceId: 'workspace' } }) }));
vi.mock('../../services/billing-api', async original => ({ ...await original<typeof import('../../services/billing-api')>(),
  billingApi: { orders: vi.fn(), payments: vi.fn(), checkout: vi.fn() }, billingRequest: vi.fn() }));
const order: PaymentOrder = {
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', organizationId: 'org', snapshot: { id: 'product-1', name: '算力包', priceFen: 9900, credits: 1000, planCode: null, durationDays: 0 },
  status: 'approved', createdAt: '2026-11-16T01:00:00Z', paymentChannel: 'alipay', paymentId: 'payment-1',
  merchantOrderNo: 'LD-merchant-order', tradeNo: 'alipay-trade', paymentStatus: 'paid', fulfillment: 'delivered', environment: 'production',
  expiresAt: '2026-11-16T02:00:00Z', paidAt: '2026-11-16T01:10:00Z', paymentError: null,
  refundId: null, refundStatus: null, refundError: null, refundReason: null, refundAmountFen: null,
};
const page: PaymentOrderPage = { items: [order], total: 1, pageInfo: { page: 1, totalPages: 1, hasNextPage: false, hasPreviousPage: false } };
const operations: PaymentOperations = { ...page, options: { enabled: false, environment: null }, versions: [{ version: 'merchant-v1', environment: 'production' }],
  errors: [{ id: 'error-1', paymentId: 'payment-1', stage: 'query', errorCode: 'ALIPAY_REQUEST_UNCERTAIN', createdAt: order.createdAt }],
  reconciliations: [{ id: 'bill-1', configVersion: 'merchant-v1', billDate: '2026-11-15', status: 'completed', lastError: null, updatedAt: order.createdAt,
    summary: { paymentFen: 9900 }, differences: [{ type: 'payment_mismatch', orderNo: 'LD-merchant-order' }] }],
};
function show(props: Parameters<typeof PaymentOrdersPanel>[0] = {}) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}><PaymentOrdersPanel {...props} /></QueryClientProvider>);
}
beforeEach(() => {
  vi.clearAllMocks(); vi.mocked(billingApi.orders).mockResolvedValue(structuredClone(page));
  vi.mocked(billingApi.payments).mockResolvedValue(structuredClone(operations)); vi.mocked(billingRequest).mockResolvedValue({});
});
describe('durable payment history', () => {
  it('loads server history and full identifiers, allowing readonly users to view and query', async () => {
    show(); fireEvent.click(await screen.findByRole('button', { name: order.id }));
    expect(screen.getByText('订单详情')).toBeInTheDocument(); expect(screen.getByText(order.tradeNo!)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /继续支付/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /全额退款/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `查询订单 ${order.id}` }));
    await waitFor(() => expect(billingRequest).toHaveBeenCalledWith(`billing/orders/${order.id}/refresh-payment`, {}));
    expect(billingApi.checkout).not.toHaveBeenCalled();
  });
  it('paginates and recovers from a server error', async () => {
    vi.mocked(billingApi.orders).mockRejectedValueOnce(new Error('订单暂时不可用')).mockResolvedValueOnce({ ...page, total: 21, pageInfo: { ...page.pageInfo, totalPages: 2, hasNextPage: true } }).mockResolvedValueOnce({ ...page, pageInfo: { ...page.pageInfo, page: 2, hasPreviousPage: true } });
    show(); await screen.findByText('订单暂时不可用'); fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByRole('button', { name: order.id }); fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(billingApi.orders).toHaveBeenCalledWith(2));
  });
  it('exposes continue-payment only to owners when checkout is enabled', async () => {
    vi.mocked(billingApi.orders).mockResolvedValue({ ...page, items: [{ ...order, snapshot:{...order.snapshot,credits:0,planCode:'all_features',durationDays:30},status: 'pending', paymentStatus: 'pending' }] });
    vi.mocked(billingApi.checkout).mockRejectedValue(new Error('支付暂未开放'));
    show({ canPurchase: true, paymentEnabled: true });
    fireEvent.click(await screen.findByRole('button', { name: /继续支付/ }));
    await screen.findByText('支付暂未开放'); expect(billingApi.checkout).toHaveBeenCalledWith(order.id);
  });
  it('shows distinct payment, delivery and refund outcomes', () => {
    expect(paymentLabel({ ...order, fulfillment: 'pending' })).toContain('开通处理中');
    expect(paymentLabel({ ...order, refundStatus: 'pending' })).toContain('算力已冻结');
    expect(paymentLabel({ ...order, refundStatus: 'succeeded' })).toBe('已全额退款');
    expect(paymentLabel({ ...order, paymentStatus: 'closed' })).toBe('支付已关闭');
    expect(paymentLabel({ ...order, paymentStatus: 'pending', paymentError: 'TIMEOUT' })).toBe('支付结果待确认');
  });
  it('requires explicit refund confirmation and reason, and exposes reconciliation diagnostics', async () => {
    show({ admin: true }); await screen.findByText('在线收款未开放', { exact: false });
    expect(screen.getByText('ALIPAY_REQUEST_UNCERTAIN')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /全额退款/ }));
    expect(billingRequest).not.toHaveBeenCalled();
    const confirm = screen.getByRole('button', { name: '确认退款并冻结算力' }); expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText('审批依据'), { target: { value: '客户申请全额退款' } }); fireEvent.click(confirm);
    await waitFor(() => expect(billingRequest).toHaveBeenCalledWith('platform-billing/payments/payment-1/refund', { reason: '客户申请全额退款' }));
    fireEvent.change(screen.getByLabelText('账单日期'), { target: { value: '2026-11-15' } });
    fireEvent.click(screen.getByRole('button', { name: '核对账单' }));
    await waitFor(() => expect(billingRequest).toHaveBeenCalledWith('platform-billing/reconciliations', { configVersion: 'merchant-v1', billDate: '2026-11-15' }));
    expect(screen.getByText(/payment_mismatch/)).toBeInTheDocument();
  });
});
