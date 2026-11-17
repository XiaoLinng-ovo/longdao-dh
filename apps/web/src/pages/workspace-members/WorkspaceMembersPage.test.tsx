import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { AiModelConfig } from '../../features/workspace/types';
import { WorkspaceMembersPage } from './WorkspaceMembersPage';
import { useGlobalStore } from '../../app/providers/global-store';

const aiModels: AiModelConfig[] = [
  {
    id: 'ai-model-1',
    workspaceId: 'ws-1',
    name: 'DeepSeek 默认模型',
    provider: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    hasApiKey: false,
    apiKeyMasked: '',
    model: 'deepseek-chat',
    enabled: true,
    isDefault: true,
    createdBy: 'user-1',
    createdAt: '2026-09-18T00:00:00.000Z',
    updatedAt: '2026-09-18T00:00:00.000Z',
  },
];

function createClient() {
  return {
    aiModels: {
      list: vi.fn().mockResolvedValue(aiModels),
      testConnection: vi.fn(),
      testModels: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
  } as unknown as PlatformDataClient;
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={createClient()}>
        <WorkspaceMembersPage />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
}

describe('WorkspaceMembersPage', () => {
  beforeEach(() => {
    useGlobalStore.setState({ currentWorkspace: null });
  });

  it('keeps single super admin mode and renders AI model config', async () => {
    renderPage();
    expect(screen.queryByText('单超级管理员模式')).not.toBeInTheDocument();
    expect(screen.getByText('AI 大模型配置')).toBeInTheDocument();
    expect(await screen.findByText('DeepSeek 默认模型')).toBeInTheDocument();
    expect(screen.queryByText('添加成员')).not.toBeInTheDocument();
  });
});
