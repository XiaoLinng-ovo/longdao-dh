import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';

describe('platform workflow', () => {
  it('submits scoped search and does not show an empty unread badge', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: '从高潜商品开始' }, { timeout: 5000 });
    expect(screen.getByRole('button', { name: '通知' }).querySelector('i')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索' }), { target: { value: '测试 商品' } });
    fireEvent.click(screen.getByRole('button', { name: '提交搜索' }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBe('测试 商品'));
    expect(window.location.pathname).toBe('/product-selection');
    fireEvent.change(screen.getByRole('combobox', { name: '搜索范围' }), { target: { value: 'videos' } });
    fireEvent.click(screen.getByRole('button', { name: '提交搜索' }));
    await screen.findByRole('heading', { name: '匹配商品相关素材' });
    expect(window.location.pathname).toBe('/video-materials');
    expect(new URLSearchParams(window.location.search).get('q')).toBe('测试 商品');
  });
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
    expect(await screen.findByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/product-selection');
  });

  it('selects a product, confirms, and enters video materials', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: '从高潜商品开始' });
    fireEvent.click(screen.getByRole('link', { name: /数据选品/ }));
    await screen.findByTestId('product.card.p1');
    fireEvent.click(screen.getByTestId('product.select.p1'));
    fireEvent.click(screen.getByTestId('product.confirm'));
    await screen.findByRole('heading', { name: '匹配商品相关素材' }, { timeout: 5000 });
    expect(window.localStorage.getItem('longdao.workflow.v1')).toContain('p1');
  });

  it('does not expose an in-platform role switch', async () => {
    render(<App />);
    await screen.findByRole('button', { name: '打开用户信息' });
    expect(within(screen.getByRole('navigation', {name:'主导航'})).queryByRole('link', {name:'账户信息'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name:'退出登录'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name:'打开用户信息'}));
    fireEvent.click(screen.getByRole('link', {name:'账户信息'}));
    expect(screen.queryByRole('button', { name: /平台管理员/ })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '账户信息', level:2 }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText(/权限由登录会话决定/)).not.toBeInTheDocument();
  });

  it('exposes the stable navigation links for the default operator account', async () => {
    render(<App />);
    await screen.findByRole('navigation', { name: '主导航' });
    await waitFor(() => expect(screen.queryByText('正在加载经营数据...')).not.toBeInTheDocument());
    const links = [
      ['/product-selection', '数据选品'],
      ['/recreation', '视频 / 图片复刻'],
      ['/video-materials', '短视频素材筛选'],
      ['/content-fission', '裂变短视频'],
      ['/creation-history', '创作记录'],
      ['/prompts', '提示词管理'],
      ['/generation-tasks', '生成任务'],
      ['/appeals', '我的申诉'],
      ['/messages', '消息中心'],
      ['/billing', '订阅中心'],
      ['/resource-center', '资源中心'],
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

  it('groups recreation under the dedicated custom fission navigation', async () => {
    render(<App />);
    const navigation = await screen.findByRole('navigation', { name: '主导航' });
    const recreationLink = within(navigation).getByRole('link', { name: '视频 / 图片复刻' });
    const coreCaption = within(navigation).getByText('核心工作流');
    const customFissionCaption = within(navigation).getByText('自定义裂变');

    expect(customFissionCaption.nextElementSibling).toContainElement(recreationLink);
    expect(coreCaption.nextElementSibling).not.toContainElement(recreationLink);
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

  it('opens recreation preparation as an independent workflow page', async () => {
    render(<App />);
    await screen.findByRole('navigation', { name: '主导航' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('link', { name: '视频 / 图片复刻' }));
    const prep = await screen.findByRole('region', { name: '复刻素材准备' }, { timeout: 5000 });
    expect(within(prep).getByRole('heading', { name: '主体参考图' })).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('link', { name: '创作记录' })).toHaveAttribute('href', '/creation-history');
    expect(screen.queryByRole('heading', { name: '视频复刻', level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByText('自定义裂变 · 独立模块')).not.toBeInTheDocument();
    expect(screen.queryByText('用主体参考图与参考视频创作新脚本和视频，无需关联选品商品。')).not.toBeInTheDocument();
    expect(screen.queryByText(/已选商品/)).not.toBeInTheDocument();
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
    await screen.findByRole('heading', { name: '从高潜商品开始' });
    fireEvent.click(screen.getByRole('link', { name: /数据选品/ }));
    await screen.findByTestId('product.card.p1');
    expect(screen.getByTestId('product.card.p1')).toHaveClass('checked');
    await waitFor(() => {
      const persisted = JSON.parse(window.localStorage.getItem('longdao.workflow.v1') ?? '{}');
      expect(persisted.count).toBe(5);
      expect(persisted.selectedProductIds).toEqual(['p1']);
    });
  });

});

