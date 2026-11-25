import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlipayConfigPanel } from './AlipayConfigPanel';
import { billingApi, billingRequest, type AlipayConfigStatus } from '../../services/billing-api';

vi.mock('../../features/auth/auth-session', () => ({ useAuthSession: () => ({ session: { id: 'billing-admin', workspaceId: 'workspace' } }) }));
vi.mock('../../services/billing-api', async original => ({ ...await original<typeof import('../../services/billing-api')>(),
  billingApi: { alipayConfig: vi.fn() }, billingRequest: vi.fn() }));
const version = 'secure-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const status: AlipayConfigStatus = { activeVersion: null, enabled: false, managed: false, revision: 0, vaultReady: true,
  environment: 'production', availability: { enabled: false, environment: null },
  versions: [{ id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', version, createdAt: '2026-11-17T00:00:00Z' }] };
function show() {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}><AlipayConfigPanel /></QueryClientProvider>);
}
function fill() {
  for (const [label, value] of [['应用 APPID', '2026111700000001'], ['商户 PID', '2088000000000001'],
    ['异步通知地址', 'https://merchant.invalid/api/payments/alipay/notify'], ['付款返回地址', 'https://merchant.invalid/billing'],
    ['应用私钥（PEM）', 'PRIVATE-TEST-ONLY'], ['支付宝公钥（PEM）', 'PUBLIC-TEST-ONLY'], ['当前管理员密码', 'password-test-only']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}
beforeEach(() => {
  vi.clearAllMocks(); vi.mocked(billingApi.alipayConfig).mockResolvedValue(structuredClone(status));
  vi.mocked(billingRequest).mockResolvedValue({ version });
});
describe('secure Alipay configuration', () => {
  it('never reads old secrets, masks new private key and saves without activation or local storage', async () => {
    const local = vi.spyOn(Storage.prototype, 'setItem');
    show(); await screen.findByText('新增配置版本');
    expect(screen.getByLabelText('应用私钥（PEM）')).toHaveValue('');
    expect(screen.getByLabelText('应用私钥（PEM）')).toHaveClass('alipay-masked');
    fill(); fireEvent.click(screen.getByRole('button', { name: '校验并加密保存' }));
    await screen.findByText(/配置已加密保存，本地校验通过/);
    expect(billingRequest).toHaveBeenCalledTimes(1);
    expect(billingRequest).toHaveBeenCalledWith('platform-billing/alipay-config/versions', expect.objectContaining({
      adminPassword: 'password-test-only', config: expect.objectContaining({ privateKey: 'PRIVATE-TEST-ONLY', mode: 'public-key' }),
    }));
    expect(screen.getByLabelText('应用私钥（PEM）')).toHaveValue('');
    expect(screen.getByLabelText('当前管理员密码')).toHaveValue('');
    expect(local).not.toHaveBeenCalled(); local.mockRestore();
  });
  it('requires explicit confirmation and password before enabling new checkout', async () => {
    show(); await screen.findByText('新增配置版本');
    fireEvent.change(screen.getByLabelText('使用配置版本'), { target: { value: version } });
    fireEvent.click(screen.getByLabelText('启用新订单收款'));
    fireEvent.click(screen.getByRole('button', { name: '应用收款设置' }));
    expect(billingRequest).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '确认应用' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('确认管理员密码'), { target: { value: 'confirm-only' } });
    fireEvent.click(screen.getByRole('button', { name: '确认应用' }));
    await waitFor(() => expect(billingRequest).toHaveBeenCalledWith('platform-billing/alipay-config/activation', {
      activeVersion: version, enabled: true, revision: 0, adminPassword: 'confirm-only',
    }));
    await screen.findByText('收款设置已更新，请核实商户及支付宝授权状态。');
    expect(screen.queryByLabelText('确认管理员密码')).not.toBeInTheDocument();
  });
  it('blocks save without a master key while allowing emergency disable', async () => {
    vi.mocked(billingApi.alipayConfig).mockResolvedValue({ ...status, enabled: true, activeVersion: version, managed: true, vaultReady: false });
    show(); await screen.findByText(/服务器尚未配置支付加密主密钥/);
    expect(screen.getByLabelText('应用 APPID')).toBeDisabled();
    expect(screen.getByRole('button', { name: '校验并加密保存' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '应用收款设置' })).toBeDisabled();
    // A locked vault must not prevent shutting off newly initiated payments.
    fireEvent.click(screen.getByLabelText('启用新订单收款'));
    expect(screen.getByRole('button', { name: '应用收款设置' })).toBeEnabled();
  });
  it('switches certificate fields and clears password after validation errors', async () => {
    vi.mocked(billingRequest).mockRejectedValue(new Error('配置校验失败'));
    show(); await screen.findByText('新增配置版本'); fill();
    fireEvent.click(screen.getByRole('button', { name: '校验并加密保存' }));
    await screen.findByText('配置校验失败'); expect(screen.getByLabelText('当前管理员密码')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('验签方式'), { target: { value: 'certificate' } });
    expect(screen.queryByLabelText('支付宝公钥（PEM）')).not.toBeInTheDocument();
    expect(screen.getByLabelText('应用公钥证书')).toHaveValue('');
    expect(screen.getByLabelText('支付宝根证书')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: '清空填写' }));
    expect(screen.getByLabelText('应用私钥（PEM）')).toHaveValue('');
  });
  it('shows backend permission failures without rendering the configuration form', async () => {
    vi.mocked(billingApi.alipayConfig).mockRejectedValue(new Error('需要独立的平台计费管理员授权'));
    show(); await screen.findByText('需要独立的平台计费管理员授权');
    expect(screen.queryByLabelText('应用私钥（PEM）')).not.toBeInTheDocument();
  });
});
