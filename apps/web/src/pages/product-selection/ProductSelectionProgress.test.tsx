import { act, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ProductSelectionPage } from './ProductSelectionPage';

it.each([false,true])('选品加载等待实际请求结束，失败=%s', async fail => {
  let resolve!: (value: []) => void, reject!: (reason: Error) => void;
  const pending = new Promise<[]>((yes,no) => { resolve=yes; reject=no; });
  const listProducts = vi.fn().mockReturnValueOnce(pending);
  await act(async () => { render(<ProductSelectionPage selectedProductIds={[]} listProducts={listProducts} onSelectedProductIdsChange={vi.fn()} onConfirm={vi.fn()} />); });
  expect(screen.getByText('正在加载商品数据...')).toBeInTheDocument();
  expect(screen.getByRole('progressbar', { name: '正在加载商品数据...进度' })).not.toHaveAttribute('aria-valuenow');
  expect(screen.queryByTestId('product.start')).not.toBeInTheDocument();
  expect(screen.queryByText('88%')).not.toBeInTheDocument();
  await act(async () => { if(fail) reject(new Error('测试请求失败')); else resolve([]); });
  await waitFor(() => expect(screen.queryByRole('progressbar', { name: '正在加载商品数据...进度' })).not.toBeInTheDocument());
  expect(screen.queryByText('100%')).not.toBeInTheDocument();
  if(fail) expect(screen.getByRole('alert')).toHaveTextContent('测试请求失败');
});

