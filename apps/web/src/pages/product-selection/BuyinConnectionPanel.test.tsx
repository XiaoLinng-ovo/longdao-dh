import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BuyinConnectionPanel } from './BuyinConnectionPanel';

function connectionApi() {
  return {
    get: vi.fn().mockResolvedValue({
      status: 'connected' as const,
      displayName: '授权达人',
      subjectType: 'kol',
      maskedSubjectId: '1234****9012',
      capabilities: { productSearch: true, productDetail: true, sku: false, popularVideos: false as const },
      lastVerifiedAt: '2026-12-01T00:00:00.000Z',
    }),
    authorize: vi.fn().mockResolvedValue({ authorizationUrl: 'https://official.example/authorize' }),
    verify: vi.fn().mockResolvedValue({ status: 'connected' as const }),
    disconnect: vi.fn().mockResolvedValue({ status: 'disconnected' as const, upstreamRevoked: true }),
  };
}

it('does not expose Baiying connection status to ordinary employees', () => {
  const api = connectionApi();
  const { container } = render(<BuyinConnectionPanel role="brand_operator" api={api} />);
  expect(container).toBeEmptyDOMElement();
  expect(api.get).not.toHaveBeenCalled();
});

it('lets enterprise administrators manage only the workspace connection', async () => {
  const api = connectionApi();
  render(<BuyinConnectionPanel role="tenant_admin" api={api} />);
  expect(await screen.findByText('已连接')).toBeInTheDocument();
  expect(screen.getByText(/授权达人/)).toBeInTheDocument();
  expect(screen.queryByText(/采集/)).not.toBeInTheDocument();
  expect(api.get).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole('button', { name: '解除百应连接' }));
  expect(screen.getByText('确认解除？')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '解除' }));
  await waitFor(() => expect(api.disconnect).toHaveBeenCalledOnce());
  expect(await screen.findByText('未连接')).toBeInTheDocument();
});

it('allows platform administrators to inspect the same connection state', async () => {
  const api = connectionApi();
  render(<BuyinConnectionPanel role="platform_admin" api={api} />);
  expect(await screen.findByText('已连接')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '验证百应连接' })).toBeInTheDocument();
});
