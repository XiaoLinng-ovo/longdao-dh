import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';

describe('platform workflow', () => {
  it('redirects to product selection and exposes only creation workflow navigation', async () => {
    render(<App />);
    await screen.findByRole('navigation', { name: '主导航' }, { timeout: 5000 });
    await waitFor(() => expect(window.location.pathname).toBe('/product-selection'));
    expect(screen.getByRole('link', { name: /数据选品/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /营销分析|智能投流|总览首页/ })).not.toBeInTheDocument();
  });

  it.each(['/adflow', '/dashboard/legacy', '/analytics', '/settings/platforms'])('redirects hidden URL %s to product selection', async (path) => {
    window.history.replaceState(null, '', path);
    render(<App />);
    expect(await screen.findByTestId('product.start')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/product-selection');
  });

  it('selects a product, confirms, and enters video materials', async () => {
    render(<App />);
    await screen.findByTestId('product.start');
    fireEvent.click(screen.getByRole('link', { name: /数据选品/ }));
    fireEvent.click(screen.getByTestId('product.start'));
    await waitFor(() => expect(screen.getByTestId('product.card.p1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('product.select.p1'));
    fireEvent.click(screen.getByTestId('product.confirm'));
    await screen.findByRole('heading', { name: '匹配高转化内容' }, { timeout: 5000 });
    expect(window.localStorage.getItem('longdao.workflow.v1')).toContain('p1');
  });

  it('does not expose an in-platform role switch', async () => {
    render(<App />);
    await screen.findByRole('link', { name: /设置/ });
    fireEvent.click(screen.getByRole('link', { name: /设置/ }));
    expect(screen.queryByRole('button', { name: /平台管理员/ })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '账号与平台设置' })).toBeInTheDocument();
    expect(screen.queryByText(/权限由登录会话决定/)).not.toBeInTheDocument();
  });

  it('exposes the stable navigation links for the default operator account', async () => {
    render(<App />);
    await screen.findByRole('navigation', { name: '主导航' });
    await waitFor(() => expect(screen.queryByText('正在加载经营数据...')).not.toBeInTheDocument());
    const links = [
      ['/product-selection', '数据选品'],
      ['/video-materials', '短视频素材筛选'],
      ['/content-fission', '裂变短视频'],
      ['/prompts', '提示词管理'],
      ['/generation-tasks', '生成任务'],
        ['/billing', '费用中心'],
      ['/resource-center', '资源中心'],
      ['/settings', '设置'],
    ] as const;

    for (const [href, label] of links) {
      expect(screen.getByRole('link', { name: new RegExp(label) })).toHaveAttribute('href', href);
    }
    expect(within(screen.getByRole('navigation', { name: '主导航' })).getAllByRole('link')).toHaveLength(links.length);
    expect(screen.queryByRole('link', { name: /工作空间/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /成员/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /模型配置/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /任务与成本|审核与成本/ })).not.toBeInTheDocument();
  });

  it('cleans malformed persisted state', async () => {
    window.localStorage.setItem('longdao.workflow.v1', '{broken');
    render(<App />);
    await screen.findByRole('navigation', { name: '主导航' });
    await waitFor(() => expect(screen.queryByText('正在加载经营数据...')).not.toBeInTheDocument());
    expect(window.localStorage.getItem('longdao.workflow.v1')).not.toBe('{broken');
  });

  it('uses clean outline icons and marks only the current sidebar route', async () => {
    render(<App />);
    await screen.findByRole('navigation', { name: '主导航' });
    const navigation = screen.getByRole('navigation', { name: '主导航' });
    for (const link of within(navigation).getAllByRole('link')) {
      expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(link.querySelector('svg')).toHaveAttribute('stroke-width', '1.7');
      expect(link.querySelector('em')).toBeNull();
      expect(link).toHaveAttribute('title', link.getAttribute('aria-label'));
    }
    const productLink = within(navigation).getByRole('link', { name: '数据选品' });
    fireEvent.click(productLink);
    await waitFor(() => expect(productLink).toHaveAttribute('aria-current', 'page'));
    expect(navigation.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    const videoLink = within(navigation).getByRole('link', { name: '短视频素材筛选' });
    fireEvent.click(videoLink);
    await waitFor(() => expect(videoLink).toHaveAttribute('aria-current', 'page'));
    expect(productLink).not.toHaveAttribute('aria-current');
    expect(navigation.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  });

  it('restores workflow configuration and unfinished product selections', async () => {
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
    await screen.findByTestId('product.start');
    fireEvent.click(screen.getByRole('link', { name: /数据选品/ }));
    fireEvent.click(screen.getByTestId('product.start'));
    await waitFor(() => expect(screen.getByTestId('product.card.p1')).toBeInTheDocument());
    expect(screen.getByTestId('product.card.p1')).toHaveClass('checked');
    await waitFor(() => {
      const persisted = JSON.parse(window.localStorage.getItem('longdao.workflow.v1') ?? '{}');
      expect(persisted.count).toBe(5);
      expect(persisted.selectedProductIds).toEqual(['p1']);
    });
  });

});

