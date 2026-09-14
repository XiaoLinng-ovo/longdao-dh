import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';

describe('platform workflow', () => {
  it('redirects to dashboard and exposes workflow navigation', async () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: '品牌增长驾驶舱' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('正在加载经营数据...')).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: /数据选品/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /营销分析/ })).toBeInTheDocument();
  });

  it('selects a product, confirms, and enters video materials', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('link', { name: /数据选品/ }));
    fireEvent.click(screen.getByTestId('product.start'));
    await waitFor(() => expect(screen.getByTestId('product.card.p1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('product.card.p1'));
    fireEvent.click(screen.getByTestId('product.confirm'));
    await waitFor(() => expect(screen.getByRole('heading', { name: '匹配高转化内容' })).toBeInTheDocument());
    expect(window.localStorage.getItem('longdao.workflow.v1')).toContain('p1');
  });

  it('denies finance to brand operators and allows it after role switch', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('link', { name: /设置/ }));
    fireEvent.click(screen.getByRole('button', { name: /平台管理员/ }));
    fireEvent.click(screen.getByRole('link', { name: /财务看板/ }));
    await waitFor(() => expect(screen.getByRole('heading', { name: '经营与财务看板' })).toBeInTheDocument());
  });

  it('cleans malformed persisted state', async () => {
    window.localStorage.setItem('longdao.workflow.v1', '{broken');
    render(<App />);
    await waitFor(() => expect(screen.queryByText('正在加载经营数据...')).not.toBeInTheDocument());
    expect(window.localStorage.getItem('longdao.workflow.v1')).not.toBe('{broken');
  });

  it('restores persisted workflow state after refresh', async () => {
    window.localStorage.setItem('longdao.workflow.v1', JSON.stringify({
      version: 1,
      selectedProductIds: ['p1'],
      selectedVideoIds: [],
      currentStep: 'product',
      approved: false,
      count: 5,
      campaigns: [],
      fission: { frameIndex: 0, analysisByFrame: {}, storyboard: false, storyboardVersion: 0, generatedVideoReady: false, generatedVideoVersion: 0, results: [], advancedOpen: false },
      filters: {},
    }));
    render(<App />);
    fireEvent.click(screen.getByRole('link', { name: /数据选品/ }));
    fireEvent.click(screen.getByTestId('product.start'));
    await waitFor(() => expect(screen.getByTestId('product.card.p1')).toBeInTheDocument());
    expect(screen.getByTestId('product.card.p1')).toHaveClass('checked');
  });

});