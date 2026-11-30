import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingPage } from './BillingPage';
import { PlatformBillingPage, yuanToFen } from './PlatformBillingPage';
import { billingApi, type BillingSummary } from '../../services/billing-api';

vi.mock('../../features/auth/auth-session', () => ({ useAuthSession: () => ({ mode: 'server', session: { id: 'customer', workspaceId: 'workspace' } }) }));
vi.mock('../../services/billing-api', async importOriginal => ({ ...await importOriginal<typeof import('../../services/billing-api')>(), billingApi: { summary: vi.fn(), order: vi.fn(), platform: vi.fn(), orders: vi.fn(), checkout: vi.fn(), payments: vi.fn() } }));
const product = { id: 'product-1', name: '全部功能月订阅', priceFen: 9900, credits: 0, planCode: 'all_features', durationDays: 30 };
const summary: BillingSummary = {
  account: { organizationId: 'org', ownerUserId: 'customer', planName: '标准版', planCode: 'standard', subscriptionUntil: '2099-01-01T00:00:00Z', status: 'active', concurrencyLimit: 2 },
  isPlatformOperator: false, canPurchase: true, products: [product], rates: [], ledger: [], orders: [], reservations: [],
  balances: [{ kind: 'paid', available: 80, reserved: 20, consumed: 10 }, { kind: 'gift', available: 5, reserved: 0, consumed: 0 }],
  subscription:{planCode:'all_features',planName:'全部功能订阅',subscriptionUntil:'2099-01-01T00:00:00Z',status:'active',active:true},usage:[],
};
function show(page = <BillingPage />, route = '/billing') {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}><MemoryRouter initialEntries={[route]}>{page}</MemoryRouter></QueryClientProvider>);
}
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  vi.mocked(billingApi.summary).mockResolvedValue(structuredClone(summary));
  vi.mocked(billingApi.orders).mockResolvedValue({ items: [], total: 0, pageInfo: { page: 1, totalPages: 0, hasNextPage: false, hasPreviousPage: false } });
});
describe('enterprise time subscription', () => {
  it('shows task details without a platform task fee column', async () => {
    vi.mocked(billingApi.summary).mockResolvedValue({ ...summary, usage: [{ id: 'usage-1', taskId: 'task-12345678', taskType: 'product-video', status: 'succeeded', createdAt: '2026-11-23T00:00:00Z' }] });
    show();
    expect(await screen.findByRole('link', { name: 'task-123' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['任务', '类型', '状态', '提交时间']);
    expect(screen.getByText('视频生成')).toBeInTheDocument();
    expect(screen.getByText('已完成')).toBeInTheDocument();
    expect(screen.queryByText('不收费')).not.toBeInTheDocument();
    expect(screen.getAllByRole('cell')).toHaveLength(4);
  });
  it('shows subscription, empty usage and hides balances and platform management', async () => {
    show();
    expect(await screen.findByText('使用中')).toBeInTheDocument();
    expect(screen.queryByRole('heading',{name:'订阅中心'})).not.toBeInTheDocument();
    expect(screen.queryByText(/企业 API Key 的模型费用/)).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'刷新企业订阅'})).toBeInTheDocument();
    expect(screen.getByText('暂无订阅任务记录')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '订阅管理' })).not.toBeInTheDocument();
    expect(screen.queryByText('85')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '算力流水' })).not.toBeInTheDocument();
  });
  it('shows expiration and permits renewal without legacy trial counters', async () => {
    vi.mocked(billingApi.summary).mockResolvedValue({ ...summary, subscription:{...summary.subscription!,subscriptionUntil:'2020-01-01T00:00:00Z',active:false},freeGeneration: false });
    show();
    expect(await screen.findByText('已到期')).toBeInTheDocument();
    expect(screen.queryByText(/视频额度：已成功/)).not.toBeInTheDocument();
    expect(screen.getByText(/暂不能开始新业务任务/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab',{name:'续费订阅'}));
    expect(screen.getByRole('button',{name:'购买订阅'})).toBeEnabled();
  });
  it('uses the same purchase key after a network failure and never claims payment success', async () => {
    vi.mocked(billingApi.order).mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce({ id: 'order-1', status: 'pending' });
    show();
    await screen.findByText('使用中');
    fireEvent.click(screen.getByRole('tab', { name: '续费订阅' }));
    fireEvent.click(screen.getByRole('button', { name: '购买订阅' }));
    expect(billingApi.order).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认提交订单' }));
    await screen.findByText('网络中断');
    fireEvent.click(screen.getByRole('button', { name: '确认提交订单' }));
    expect(await screen.findByText(/订阅尚未开通/)).toBeInTheDocument();
    expect(vi.mocked(billingApi.order).mock.calls[1]).toEqual(vi.mocked(billingApi.order).mock.calls[0]);
  });
  it('recovers from load errors and denies purchases to nonowners', async () => {
    vi.mocked(billingApi.summary).mockRejectedValueOnce(new Error('账户暂时不可用')).mockResolvedValueOnce({ ...summary, canPurchase: false });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('账户暂时不可用');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText('使用中');
    fireEvent.click(screen.getByRole('tab', { name: '续费订阅' }));
    expect(screen.getByRole('button', { name: '购买订阅' })).toBeDisabled();
  });
  it('shows a forbidden state when a customer directly opens platform billing', async () => {
    vi.mocked(billingApi.platform).mockRejectedValue(new Error('需要独立的平台计费管理员授权'));
    show(<PlatformBillingPage />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('需要独立的平台计费管理员授权'));
    expect(screen.getByRole('link', { name: '返回订阅中心' })).toBeInTheDocument();
  });
  it('treats the browser return as a verification hint, not proof of payment', async () => {
    show(<BillingPage />, '/billing?payment_return=1&trade_status=TRADE_SUCCESS');
    await screen.findByText('正在核验付款及订阅开通状态，请以订单结果为准。');
    expect(screen.getByRole('tab', { name: '订阅订单' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(billingApi.orders).toHaveBeenCalledWith(1));
    expect(billingApi.order).not.toHaveBeenCalled();
    expect(screen.queryByText('已付款 · 算力已到账')).not.toBeInTheDocument();
  });
  it('keeps the saved order accessible when online checkout fails', async () => {
    vi.mocked(billingApi.summary).mockResolvedValue({ ...summary, paymentOptions: { enabled: true, environment: 'production' } });
    vi.mocked(billingApi.order).mockResolvedValue({ id: 'saved-online-order', status: 'pending' });
    vi.mocked(billingApi.checkout).mockRejectedValue(new Error('收银台暂时不可用'));
    show(); await screen.findByText('使用中');
    fireEvent.click(screen.getByRole('tab', { name: '续费订阅' }));
    fireEvent.click(screen.getByRole('button', { name: '购买订阅' }));
    fireEvent.click(screen.getByRole('button', { name: '确认并前往支付宝' }));
    await screen.findByText('收银台暂时不可用');
    expect(billingApi.checkout).toHaveBeenCalledWith('saved-online-order');
    expect(screen.getByRole('tab', { name: '订阅订单' })).toHaveAttribute('aria-selected', 'true');
    expect(billingApi.order).toHaveBeenCalledTimes(1);
  });
});
describe('exact payment amounts', () => {
  it('converts decimal yuan without floating point rounding', () => {
    expect(yuanToFen('0.29')).toBe(29);
    expect(yuanToFen('99.9')).toBe(9990);
    for (const invalid of ['0', '-1', '0.001', '1e3', 'NaN', '1000000.01']) expect(() => yuanToFen(invalid)).toThrow();
  });
});
