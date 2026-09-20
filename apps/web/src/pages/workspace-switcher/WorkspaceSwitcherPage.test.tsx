import { render, screen, waitFor } from '@testing-library/react';
import { fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { WorkspaceSummary } from '../../features/workspace/types';
import { WorkspaceSwitcherPage } from './WorkspaceSwitcherPage';
import { useGlobalStore } from '../../app/providers/global-store';

const workspaces: WorkspaceSummary[] = [
  { id: 'ws-1', name: '龙道数据集团', timezone: 'Asia/Shanghai', role: 'platform_admin' },
  { id: 'ws-2', name: '品牌增长中心', timezone: 'Asia/Shanghai', role: 'brand_operator' },
];

function createClient(select = vi.fn().mockResolvedValue(workspaces[1])): PlatformDataClient {
  return {
    workspaces: {
      list: vi.fn().mockResolvedValue(workspaces),
      select,
    },
  } as unknown as PlatformDataClient;
}

function renderPage(client: PlatformDataClient) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={client}>
        <WorkspaceSwitcherPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

describe('WorkspaceSwitcherPage', () => {
  beforeEach(() => {
    useGlobalStore.setState({ currentWorkspace: null });
  });
  it('renders workspace list and switches workspace', async () => {
    const select = vi.fn().mockResolvedValue(workspaces[1]);
    renderPage(createClient(select));
    expect((await screen.findAllByText('龙道数据集团')).length).toBeGreaterThan(0);
    expect(screen.getByText('品牌增长中心')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: /切换工作空间/ });
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(select).toHaveBeenCalledWith('ws-2'));
    expect(await screen.findByText('当前空间')).toBeInTheDocument();
    expect(useGlobalStore.getState().currentWorkspace).toEqual({ id: 'ws-2', name: '品牌增长中心' });
  });

  it('renders empty workspace state', async () => {
    renderPage({
      workspaces: {
        list: vi.fn().mockResolvedValue([]),
        select: vi.fn(),
      },
    } as unknown as PlatformDataClient);
    expect(await screen.findByText('暂无可用工作空间')).toBeInTheDocument();
  });
});
