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

  it('does not expose an in-platform role switch', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('link', { name: /设置/ }));
    expect(screen.queryByRole('button', { name: /平台管理员/ })).not.toBeInTheDocument();
    expect(screen.getByText(/权限由登录会话决定/)).toBeInTheDocument();
  });

  it('exposes the stable navigation links for the default operator account', async () => {
    render(<App />);
    await waitFor(() => expect(screen.queryByText('正在加载经营数据...')).not.toBeInTheDocument());
    const links = [
      ['/product-selection', '数据选品'],
      ['/video-materials', '短视频素材筛选'],
      ['/content-fission', '裂变短视频'],
      ['/adflow', '智能投流'],
      ['/analytics', '营销分析'],
      ['/operations', '运营看板'],
      ['/prompts', '提示词管理'],
      ['/campaign-performance', '计划绩效'],
      ['/generation-tasks', '生成任务'],
      ['/workflow-center', '工作流中心'],
      ['/review-center', '审核与成本'],
      ['/resource-center', '资源中心'],
      ['/dashboard', '总览首页'],
      ['/settings', '设置'],
    ] as const;

    for (const [href, label] of links) {
      expect(screen.getByRole('link', { name: new RegExp(label) })).toHaveAttribute('href', href);
    }
    expect(screen.queryByRole('link', { name: /工作空间/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /成员/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /模型配置/ })).not.toBeInTheDocument();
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

