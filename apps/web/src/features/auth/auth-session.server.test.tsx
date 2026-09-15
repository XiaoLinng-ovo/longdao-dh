import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerAuth } from '../../services/server-api';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { AuthSessionProvider, useAuthSession } from './auth-session';
import { ServerLogin } from '../../pages/auth/ServerLogin';
import { RoleProvider } from './useRole';
import { PlatformStateProvider } from '../../app/usePlatformState';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import { PlatformRouter } from '../../app/router';

vi.mock('../../services/api-client', () => ({
  apiMode: 'server',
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
    data: { user: { id: 'u2', email: 'creator@longdao.local', displayName: 'Creator' }, workspaceId: 'ws-7' },
    error: null,
  });
}

function meSuccessResponse() {
  return jsonResponse({
    data: { id: 'u2', email: 'creator@longdao.local', displayName: 'Creator', workspaceId: 'ws-7', role: 'creator' },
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

function renderWithServerProviders(
  ui: React.ReactElement,
  auth: ReturnType<typeof createServerAuth>,
  options: { client?: PlatformDataClient; initialEntries?: string[] } = {},
) {
  const { client, initialEntries = ['/'] } = options;
  return render(ui, {
    wrapper: ({ children }) => (
      <RoleProvider>
        <AuthSessionProvider auth={auth}>
          <PlatformStateProvider>
            <PlatformDataProvider client={client}>
              <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
            </PlatformDataProvider>
          </PlatformStateProvider>
        </AuthSessionProvider>
      </RoleProvider>
    ),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AuthSessionProvider in server mode', () => {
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

describe('server-mode auth UI switching', () => {
  it('renders ServerLogin when the server session check reports anonymous', async () => {
    const fetchMock = unauthenticatedFetch();
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth);

    await waitFor(() => expect(screen.getByRole('heading', { name: '登录龙道智能带货平台' })).toBeInTheDocument());
    expect(screen.getByTestId('login.submit')).toBeInTheDocument();
  });

  it('uses DataBoundDashboard as the default dashboard in authenticated server mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth, {
      client: dataBoundPlatformDataClient(),
      initialEntries: ['/dashboard'],
    });

    await waitFor(() => expect(screen.getByRole('heading', { name: '数据绑定驾驶舱' })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('128')).toBeInTheDocument());
  });

  it('uses DataBoundDashboard for the root path in authenticated server mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth, {
      client: dataBoundPlatformDataClient(),
      initialEntries: ['/'],
    });

    await waitFor(() => expect(screen.getByRole('heading', { name: '数据绑定驾驶舱' })).toBeInTheDocument());
  });

  it('keeps legacy DashboardPage available at /dashboard/legacy in server mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(meSuccessResponse());
    const auth = createServerAuth({ baseUrl: 'https://api.longdao.test', fetchImpl: fetchMock as unknown as typeof fetch });

    renderWithServerProviders(<PlatformRouter />, auth, { initialEntries: ['/dashboard/legacy'] });

    await waitFor(() => expect(screen.getByRole('heading', { name: '品牌增长驾驶舱' })).toBeInTheDocument());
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

    await waitFor(() => expect(screen.getByRole('heading', { name: '登录龙道智能带货平台' })).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('login.email'), { target: { value: 'creator@longdao.local' } });
    fireEvent.change(screen.getByTestId('login.password'), { target: { value: 'creator-password' } });
    fireEvent.click(screen.getByTestId('login.submit'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('https://api.longdao.test/api/auth/login', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'creator@longdao.local', password: 'creator-password' }),
    })));
    await waitFor(() => expect(screen.getByText(/当前已登录：Creator/)).toBeInTheDocument());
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

    await waitFor(() => expect(screen.getByRole('heading', { name: '登录龙道智能带货平台' })).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('login.submit'));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('邮箱或密码错误。'));
  });
});


