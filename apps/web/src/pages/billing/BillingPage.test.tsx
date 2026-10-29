import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingPage } from './BillingPage';
import { PlatformBillingPage, yuanToFen } from './PlatformBillingPage';
import { billingApi, type BillingSummary } from '../../services/billing-api';

vi.mock('../../features/auth/auth-session', () => ({ useAuthSession: () => ({ mode: 'server', session: { id: 'customer', workspaceId: 'workspace' } }) }));
vi.mock('../../services/billing-api', async importOriginal => ({ ...await importOriginal<typeof import('../../services/billing-api')>(), billingApi: { summary: vi.fn(), order: vi.fn(), platform: vi.fn() } }));
const product = { id: 'product-1', name: '标准月套餐', priceFen: 9900, credits: 1000, planCode: 'standard', durationDays: 30 };
const summary: BillingSummary = {
  account: { organizationId: 'org', ownerUserId: 'customer', planName: '标准版', planCode: 'standard', subscriptionUntil: '2099-01-01T00:00:00Z', status: 'active', concurrencyLimit: 2 },
  isPlatformOperator: false, canPurchase: true, products: [product], rates: [], ledger: [], orders: [], reservations: [],
  balances: [{ kind: 'paid', available: 80, reserved: 20, consumed: 10 }, { kind: 'gift', available: 5, reserved: 0, consumed: 0 }],
};
function show(page = <BillingPage />) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}><MemoryRouter>{page}</MemoryRouter></QueryClientProvider>);
}
beforeEach(() => { vi.clearAllMocks(); vi.mocked(billingApi.summary).mockResolvedValue(structuredClone(summary)); });
describe('customer fees', () => {
  it('shows balances, empty records and hides platform management for customers', async () => {
    show();
    expect(await screen.findByText('85')).toBeInTheDocument();
    expect(screen.getByText('暂无消费记录')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '商业化管理' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '算力流水' }));
    expect(screen.getByText('暂无算力流水')).toBeInTheDocument();
  });
  it('shows remaining free workflows without a false expiry warning', async () => {
    vi.mocked(billingApi.summary).mockResolvedValue({ ...summary, account: { ...summary.account!, planCode: 'trial', subscriptionUntil: '2020-01-01T00:00:00Z' }, freeGeneration: true, videoAllowance: { limit: 3, used: 1, reserved: 1, remaining: 1, durationSeconds: 5, enabled: true } });
    show();
    expect(await screen.findByText('三次免费试用 · 5 秒视频')).toBeInTheDocument();
    expect(screen.getByText(/视频额度：已成功/)).toHaveTextContent('已成功 1/3 次');
    expect(screen.queryByText(/套餐已到期/)).not.toBeInTheDocument();
  });
  it('uses the same purchase key after a network failure and never claims payment success', async () => {
    vi.mocked(billingApi.order).mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce({ id: 'order-1', status: 'pending' });
    show();
    await screen.findByText('85');
    fireEvent.click(screen.getByRole('tab', { name: '套餐与用量包' }));
    fireEvent.click(screen.getByRole('button', { name: '提交购买订单' }));
    expect(billingApi.order).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认提交订单' }));
    await screen.findByText('网络中断');
    fireEvent.click(screen.getByRole('button', { name: '确认提交订单' }));
    expect(await screen.findByText(/尚未扣款或开通/)).toBeInTheDocument();
    expect(vi.mocked(billingApi.order).mock.calls[1]).toEqual(vi.mocked(billingApi.order).mock.calls[0]);
  });
  it('recovers from load errors and denies purchases to nonowners', async () => {
    vi.mocked(billingApi.summary).mockRejectedValueOnce(new Error('账户暂时不可用')).mockResolvedValueOnce({ ...summary, canPurchase: false });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('账户暂时不可用');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText('85');
    fireEvent.click(screen.getByRole('tab', { name: '套餐与用量包' }));
    expect(screen.getByRole('button', { name: '提交购买订单' })).toBeDisabled();
  });
  it('shows a forbidden state when a customer directly opens platform billing', async () => {
    vi.mocked(billingApi.platform).mockRejectedValue(new Error('需要独立的平台计费管理员授权'));
    show(<PlatformBillingPage />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('需要独立的平台计费管理员授权'));
    expect(screen.getByRole('link', { name: '返回费用中心' })).toBeInTheDocument();
  });
});
describe('exact payment amounts', () => {
  it('converts decimal yuan without floating point rounding', () => {
    expect(yuanToFen('0.29')).toBe(29);
    expect(yuanToFen('99.9')).toBe(9990);
    for (const invalid of ['0', '-1', '0.001', '1e3', 'NaN', '1000000.01']) expect(() => yuanToFen(invalid)).toThrow();
  });
});
