import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerAuth } from '../../services/server-api';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { AuthSessionProvider, useAuthSession,SESSION_CHANGE_KEY } from './auth-session';
import { ServerLogin } from '../../pages/auth/ServerLogin';
import { RoleProvider } from './useRole';
import { PlatformStateProvider } from '../../app/usePlatformState';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import { PlatformRouter } from '../../app/router';
import { PermissionDeniedPage } from '../../app/routes';
import { QueryClientProvider } from '../../app/providers/query-provider';

vi.mock('../../services/api-client', () => ({
  apiMode: 'server',
  apiBaseUrl: 'https://api.longdao.test',
  apiModeLabel: '真实服务',
  isMockMode: false,
  assertServerConfig: () => null,
  apiClient: {
    dashboard: {
      get: vi.fn().mockResolvedValue({
        gmv: 4820000,
        orders: 28640,
        spend: 1260000,
        roi: 3.85,
        refundRate: 1.8,
        productCount: 128,
        activeCampaignCount: 12,
        pendingMaterialCount: 5,
      }),
    },
  },
}));
vi.mock('../../services/api-config', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/api-config')>(),
  apiMode: 'server',
}));

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function unauthenticatedFetch() {
  return vi.fn().mockResolvedValue(jsonResponse({
    data: null,
    error: { message: '未登录。' },
  }, 401));
}

function loginSuccessResponse() {
  return jsonResponse({
    data: { user: { id: 'u2', email: 'operator@longdao.local', displayName: 'Operator' }, workspaceId: 'ws-7' },
    error: null,
  });
}

function meSuccessResponse() {
  return jsonResponse({
    data: { id: 'u2', email: 'operator@longdao.local', displayName: 'Operator', workspaceId: 'ws-7', role: 'brand_operator' },
    error: null,
  });
}

function adminMeSuccessResponse() {
  return jsonResponse({
    data: { id: 'u1', email: 'admin@longdao.local', displayName: 'Admin', workspaceId: 'ws-1', role: 'platform_admin' },
    error: null,
  });
}

const dashboardSnapshot = {
  gmv: 4820000,
  orders: 28640,
  spend: 1260000,
  roi: 3.85,
  refundRate: 1.8,
  productCount: 128,
  activeCampaignCount: 12,
  pendingMaterialCount: 5,
};

function dataBoundPlatformDataClient(): PlatformDataClient {
  return {
    dashboard: { get: vi.fn().mockResolvedValue(dashboardSnapshot) },
    products: { list: vi.fn().mockResolvedValue([]) },
    campaigns: { list: vi.fn().mockResolvedValue([]) },
  } as unknown as PlatformDataClient;
}

function Probe() {
  const { mode, status } = useAuthSession();
  return <span data-testid="probe">{`${mode}:${status}`}</span>;
}

function LogoutProbe() {
  const { mode, status, logout } = useAuthSession();
  return (
    <>
      <span data-testid="probe">{`${mode}:${status}`}</span>
      <button type="button" onClick={() => void logout()}>退出登录</button>
    </>
  );
}

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>;
}

function renderWithServerProviders(
  ui: React.ReactElement,
  auth: ReturnType<typeof createServerAuth>,
  options: { client?: PlatformDataClient; initialEntries?: string[] } = {},
) {
  const { client, initialEntries = ['/'] } = options;
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider>
        <RoleProvider>
          <AuthSessionProvider auth={auth}>
            <PlatformStateProvider>
              <PlatformDataProvider client={client}>
                <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
              </PlatformDataProvider>
            </PlatformStateProvider>
          </AuthSessionProvider>
        </RoleProvider>
      </QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AuthSessionProvider in server mode', () => {
  it('另一个标签页切换账号时重新校验会话，不保留旧账号身份',async()=>{
    const fetchMock=vi.fn().mockResolvedValueOnce(adminMeSuccessResponse()).mockResolvedValueOnce(meSuccessResponse());
    const auth=createServerAuth({baseUrl:'https://api.longdao.test',fetchImpl:fetchMock as typeof fetch});
    function Identity(){const {status,session}=useAuthSession();return <output>{status+':'+session?.id}</output>;}
    render(<AuthSessionProvider auth={auth}><Identity/></AuthSessionProvider>);
    await screen.findByText('authenticated:u1');
    act(()=>window.dispatchEvent(new StorageEvent('storage',{key:SESSION_CHANGE_KEY,newValue:'other-tab'})));
    await screen.findByText('authenticated:u2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('starts checking then becomes anonymous when me returns an error envelope', async () => {
    const fetchMock = unauthenticatedFetch();
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    render(<AuthSessionProvider auth={auth}><Probe /></AuthSessionProvider>);

    expect(screen.getByTestId('probe').textContent).toBe('server:checking');
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('server:anonymous'));
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/auth/me', { credentials: 'include' });
  });

  it('starts checking then authenticates when me returns a session', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { id: 'u1', email: 'admin@longdao.local', displayName: 'Admin', workspaceId: 'ws-1', role: 'platform_admin' },
      error: null,
    }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    render(<AuthSessionProvider auth={auth}><Probe /></AuthSessionProvider>);

    expect(screen.getByTestId('probe').textContent).toBe('server:checking');
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('server:authenticated'));
  });
});

  it('调用退出登录后清除会话并回到匿名状态', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: { id: 'u1', email: 'admin@longdao.local', displayName: 'Admin', workspaceId: 'ws-1', role: 'platform_admin' },
        error: null,
      }))
      .mockResolvedValueOnce(jsonResponse({ data: { loggedOut: true }, error: null }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    render(<AuthSessionProvider auth={auth}><LogoutProbe /></AuthSessionProvider>);

    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('server:authenticated'));
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));

    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('server:anonymous'));
    expect(fetchMock).toHaveBeenLastCalledWith('https://api.longdao.test/api/auth/logout', expect.objectContaining({
      method: 'POST',
      body: '{}',
    }));
  });

describe('server-mode auth UI switching', () => {
  it('renders ServerLogin when the server session check reports anonymous', async () => {
    const fetchMock = unauthenticatedFetch();
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth);

    await waitFor(() => expect(screen.getByRole('heading', { name: '欢迎回来' })).toBeInTheDocument());
    expect(screen.getByTestId('login.submit')).toBeInTheDocument();
  });


  it('未登录访问受保护路径时重定向到登录根路径', async () => {
    const fetchMock = unauthenticatedFetch();
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<><PlatformRouter /><LocationProbe /></>, auth, { initialEntries: ['/product-selection'] });

    await waitFor(() => expect(screen.getByRole('heading', { name: '欢迎回来' })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/'));
  });

  it('退出登录后平台路由回到登录页', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(meSuccessResponse())
      .mockResolvedValueOnce(jsonResponse({ data: { loggedOut: true }, error: null }));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth, {
      client: dataBoundPlatformDataClient(),
      initialEntries: ['/dashboard'],
    });

    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '打开用户信息' }));
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));

    await waitFor(() => expect(screen.getByRole('heading', { name: '欢迎回来' })).toBeInTheDocument());
    expect(fetchMock).toHaveBeenLastCalledWith('https://api.longdao.test/api/auth/logout', expect.objectContaining({
      method: 'POST',
      body: '{}',
    }));
  });

  it.each(['/workspaces', '/workspace-switcher', '/rbac', '/role-management'])('旧的%s入口统一回到个人设置，不打开工作空间或角色管理页面', async (path) => {
    const fetchMock = vi.fn().mockResolvedValue(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<><PlatformRouter /><LocationProbe /></>, auth, {
      client: dataBoundPlatformDataClient(),
      initialEntries: [path],
    });

    await waitFor(() => expect(screen.getByRole('heading', { name: '账户信息', level: 2 })).toBeInTheDocument());
    expect(screen.getByTestId('location')).toHaveTextContent('/account');
    expect(screen.queryByRole('heading', { name: '账号与平台设置' })).not.toBeInTheDocument();
    expect(screen.queryByText(/工作空间切换|成员管理/)).not.toBeInTheDocument();
  });

  it('普通员工访问旧成员入口仍不能访问企业管理', async () => {
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: vi.fn().mockResolvedValue(meSuccessResponse()) as unknown as typeof fetch });
    renderWithServerProviders(<><PlatformRouter /><LocationProbe /></>, auth, { initialEntries: ['/workspace-members'] });
    await waitFor(() => expect(screen.getByRole('heading', { name: '暂无访问权限' })).toBeInTheDocument());
    expect(screen.getByTestId('location')).toHaveTextContent('/enterprise');
    expect(screen.queryByRole('button', { name: '创建邀请' })).not.toBeInTheDocument();
  });

  it('权限不足时提示退出当前账号并重新登录，不提示切换工作空间角色', () => {
    render(<MemoryRouter><PermissionDeniedPage /></MemoryRouter>);

    expect(screen.getByText(/退出当前账号后重新登录具备相应权限的账号/)).toBeInTheDocument();
    expect(screen.queryByText(/切换工作空间角色/)).not.toBeInTheDocument();
  });
  it('退出登录后可以使用不同账号重新提交并恢复已登录页面', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(adminMeSuccessResponse())
      .mockResolvedValueOnce(jsonResponse({ data: { loggedOut: true }, error: null }))
      .mockResolvedValueOnce(loginSuccessResponse())
      .mockResolvedValueOnce(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth, {
      client: dataBoundPlatformDataClient(),
      initialEntries: ['/dashboard'],
    });

    window.localStorage.setItem('longdao.workflow.v1', JSON.stringify({ selectedProductIds: ['account-a-product'], selectedVideoIds: ['account-a-video'] }));

    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '打开用户信息' }));
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: '欢迎回来' })).toBeInTheDocument());

    const persistedAfterLogout = window.localStorage.getItem('longdao.workflow.v1');
    expect(persistedAfterLogout).toBeNull();

    fireEvent.change(screen.getByTestId('login.email'), { target: { value: 'operator@longdao.local' } });
    fireEvent.change(screen.getByTestId('login.password'), { target: { value: 'operator-password' } });
    fireEvent.click(screen.getByTestId('login.submit'));

    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '打开用户信息' })).toHaveTextContent('Operator');
    expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/auth/login', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'operator@longdao.local', password: 'operator-password' }),
    }));
  });
  it('redirects the disabled dashboard to product selection in authenticated server mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<><PlatformRouter /><LocationProbe /></>, auth, {
      client: dataBoundPlatformDataClient(),
      initialEntries: ['/dashboard'],
    });

    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
    expect(screen.getByTestId('location')).toHaveTextContent('/product-selection');
  });

  it('opens product selection for the authenticated root path', async () => {
    const fetchMock = vi.fn().mockResolvedValue(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth, {
      client: dataBoundPlatformDataClient(),
      initialEntries: ['/'],
    });

    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
  });

  it('redirects the legacy dashboard to product selection in server mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth, { initialEntries: ['/dashboard/legacy'] });

    await waitFor(() => expect(screen.getByRole('heading', { name: '从高潜商品开始' })).toBeInTheDocument());
  });
});

describe('ServerLogin', () => {
  it('submits the entered credentials and shows the returned session', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: null,
        error: { message: '未登录。' },
      }, 401))
      .mockResolvedValueOnce(loginSuccessResponse())
      .mockResolvedValueOnce(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    render(<AuthSessionProvider auth={auth}><ServerLogin /></AuthSessionProvider>);

    await waitFor(() => expect(screen.getByRole('heading', { name: '欢迎回来' })).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('login.email'), { target: { value: 'operator@longdao.local' } });
    fireEvent.change(screen.getByTestId('login.password'), { target: { value: 'operator-password' } });
    fireEvent.click(screen.getByTestId('login.submit'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/auth/login', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'operator@longdao.local', password: 'operator-password' }),
    })));
    await waitFor(() => expect(screen.getByText(/当前已登录：Operator/)).toBeInTheDocument());
  });

  it('displays the server error message when login fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        data: null,
        error: { message: '未登录。' },
      }, 401))
      .mockResolvedValueOnce(jsonResponse({
        data: null,
        error: { message: '邮箱或密码错误。' },
      }, 200));
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    render(<AuthSessionProvider auth={auth}><ServerLogin /></AuthSessionProvider>);

    await waitFor(() => expect(screen.getByRole('heading', { name: '欢迎回来' })).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('login.email'), { target: { value: 'person@example.test' } });
    fireEvent.change(screen.getByTestId('login.password'), { target: { value: 'incorrect-password' } });
    fireEvent.click(screen.getByTestId('login.submit'));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('邮箱或密码错误。'));
    fireEvent.change(screen.getByTestId('login.password'), { target: { value: 'corrected-password' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});


