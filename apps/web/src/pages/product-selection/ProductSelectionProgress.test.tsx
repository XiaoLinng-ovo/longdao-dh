import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PlatformStateProvider, usePlatformState } from '../../app/usePlatformState';
import { ActionProgressOverlay } from '../../components/ActionProgressOverlay';
import { ProductSelectionPage } from './ProductSelectionPage';

function Feedback() {
  const { actionProgress } = usePlatformState();
  return <ActionProgressOverlay open={Boolean(actionProgress)} title={actionProgress?.title ?? ''} progress={actionProgress?.progress ?? null} />;
}
afterEach(() => vi.useRealTimers());
it.each([false,true])('选品加载等待实际请求结束，失败=%s', async fail => {
  vi.useFakeTimers();
  let resolve!: (value: []) => void, reject!: (reason: Error) => void;
  const pending = new Promise<[]>((yes,no) => { resolve=yes; reject=no; });
  const listProducts = vi.fn().mockResolvedValueOnce([]).mockReturnValueOnce(pending);
  await act(async () => { render(<PlatformStateProvider><Feedback /><ProductSelectionPage selectedProductIds={[]} listProducts={listProducts} onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} /></PlatformStateProvider>); });
  fireEvent.click(screen.getByTestId('product.start'));
  expect(screen.getByRole('progressbar', { name: '正在开始选品进度' })).not.toHaveAttribute('aria-valuenow');
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(screen.getByRole('progressbar', { name: '正在开始选品进度' })).toBeInTheDocument();
  expect(screen.queryByText('88%')).not.toBeInTheDocument();
  await act(async () => { if(fail) reject(new Error('测试请求失败')); else resolve([]); });
  expect(screen.queryByRole('progressbar', { name: '正在开始选品进度' })).not.toBeInTheDocument();
  expect(screen.queryByText('100%')).not.toBeInTheDocument();
  if(fail) expect(screen.getByRole('alert')).toHaveTextContent('测试请求失败');
});

