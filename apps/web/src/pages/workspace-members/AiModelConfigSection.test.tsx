import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import type { AiModelConfig } from '../../features/workspace/types';
import { AiModelConfigSection } from './AiModelConfigSection';

const modelIds = ['model-luna', 'model-sol', 'model-terra', 'model-astra', 'model-five', 'model-six', 'model-seven'];

const configs: AiModelConfig[] = [
  {
    id: 'config-primary',
    workspaceId: 'ws-1',
    name: '主模型',
    provider: 'openai-compatible',
    baseUrl: 'https://models.example.test/v1',
    hasApiKey: true,
    apiKeyMasked: 'sk-t****test',
    model: 'model-luna',
    enabled: true,
    isDefault: true,
    createdBy: 'user-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'config-video',
    workspaceId: 'ws-1',
    name: '视频模型',
    provider: 'openai-compatible',
    baseUrl: 'https://video.example.test/v1',
    hasApiKey: true,
    apiKeyMasked: 'sk-v****test',
    model: 'model-sol',
    enabled: true,
    isDefault: false,
    createdBy: 'user-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

function renderSection({
  models = modelIds,
  savedConfigs = [],
}: {
  models?: string[];
  savedConfigs?: AiModelConfig[];
} = {}) {
  const aiModels = {
    list: vi.fn().mockResolvedValue(savedConfigs),
    testConnection: vi.fn(),
    testModels: vi.fn().mockResolvedValue({
      provider: 'openai-compatible',
      models: models.map((id) => ({ id, ownedBy: null, created: null })),
    }),
    create: vi.fn().mockResolvedValue({}),
    update: vi.fn(),
    remove: vi.fn(),
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <PlatformDataProvider client={{ aiModels } as unknown as PlatformDataClient}>
        <AiModelConfigSection />
      </PlatformDataProvider>
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('配置名称'), { target: { value: '测试配置' } });
  fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://models.example.test/v1' } });
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'test-key-not-real' } });
  return aiModels;
}

async function fetchModels() {
  fireEvent.click(screen.getByRole('button', { name: '测试拉取模型' }));
  return screen.findByRole('combobox', { name: '模型' });
}

async function waitForSavedConfigs() {
  await screen.findByText('主模型');
}

describe('AiModelConfigSection model selection', () => {
  it('shows every fetched model even when the current value already matches one model', async () => {
    const api = renderSection();
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: modelIds[0] } });
    const select = await fetchModels();
    expect(select).toHaveValue(modelIds[0]);
    for (const id of modelIds) {
      expect(within(select).getByRole('option', { name: id })).toHaveValue(id);
    }
    expect(within(select).getAllByRole('option')).toHaveLength(8);
    fireEvent.change(select, { target: { value: modelIds[6] } });
    expect(select).toHaveValue(modelIds[6]);
    fireEvent.click(screen.getByRole('button', { name: '新增配置' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ model: modelIds[6] })));
  });

  it('selects the first model when no model has been entered', async () => {
    renderSection();
    expect(await fetchModels()).toHaveValue(modelIds[0]);
  });

  it('supports manually entered models and returning to the complete dropdown', async () => {
    renderSection();
    const select = await fetchModels();
    fireEvent.change(select, { target: { value: '' } });
    const input = screen.getByRole('textbox', { name: '模型' });
    expect(input).toHaveValue(modelIds[0]);
    fireEvent.change(input, { target: { value: 'custom-private-model' } });
    fireEvent.click(screen.getByRole('button', { name: '从已拉取模型中选择' }));
    const restored = screen.getByRole('combobox', { name: '模型' });
    expect(restored).toHaveValue('custom-private-model');
    expect(within(restored).getByRole('option', { name: 'custom-private-model（当前模型）' })).toBeInTheDocument();
    for (const id of modelIds) {
      expect(within(restored).getByRole('option', { name: id })).toBeInTheDocument();
    }
  });

  it('preserves a current model not included in the fetched list', async () => {
    renderSection();
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'existing-model' } });
    expect(await fetchModels()).toHaveValue('existing-model');
  });

  it('keeps manual input available when the provider returns no models', async () => {
    renderSection({ models: [] });
    fireEvent.click(screen.getByRole('button', { name: '测试拉取模型' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '测试拉取模型' })).toBeEnabled());
    expect(screen.getByRole('textbox', { name: '模型' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '模型' })).not.toBeInTheDocument();
  });
});

describe('AiModelConfigSection connection testing', () => {
  it('requires confirmation for changes to a bound source and prevents deleting that source', async () => {
    const shared = { ...configs[0], boundCapabilities: ['video_generation' as const], revision: 2 };
    const api = renderSection({ savedConfigs: [shared] });
    api.update.mockResolvedValue(shared);
    await waitForSavedConfigs();
    expect(screen.getByRole('button', { name: '删除' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'replacement-model' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
      expect(api.update).not.toHaveBeenCalled();
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('视频生成'));
      confirm.mockReturnValue(true);
      fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
      await waitFor(() => expect(api.update).toHaveBeenCalledWith('config-primary', expect.objectContaining({ model: 'replacement-model', confirmSharedChange: true })));
    } finally { confirm.mockRestore(); }
  });
  it('tests each saved configuration by id and shows the successful result', async () => {
    const api = renderSection({ savedConfigs: configs });
    api.testConnection.mockResolvedValue({
      provider: 'openai-compatible', durationMs: 236, model: 'model-luna', modelAvailable: true, modelCount: 8,
    });
    await waitForSavedConfigs();

    expect(screen.getByRole('button', { name: '测试 主模型 的连接' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '测试 视频模型 的连接' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '测试 主模型 的连接' }));

    expect(api.testConnection).toHaveBeenCalledWith('config-primary');
    expect(await screen.findByText('模型已列出 · 236 ms（未验证生成能力）')).toBeInTheDocument();
  });

  it('keeps timeout errors isolated to the tested row', async () => {
    const api = renderSection({ savedConfigs: configs });
    api.testConnection.mockResolvedValueOnce({ provider: 'openai-compatible', durationMs: 142, model: 'model-sol', modelAvailable: true, modelCount: 8 });
    api.testConnection.mockRejectedValueOnce(new Error('连接超时（10 秒），请检查接口地址、网络出口或代理设置。'));
    await waitForSavedConfigs();

    fireEvent.click(screen.getByRole('button', { name: '测试 视频模型 的连接' }));
    expect(await screen.findByText('模型已列出 · 142 ms（未验证生成能力）')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '测试 主模型 的连接' }));
    expect(await screen.findByText('失败：连接超时（10 秒），请检查接口地址、网络出口或代理设置。')).toBeInTheDocument();

    const primaryRow = screen.getByText('主模型').closest('tr');
    const videoRow = screen.getByText('视频模型').closest('tr');
    expect(within(primaryRow as HTMLElement).getByText('失败：连接超时（10 秒），请检查接口地址、网络出口或代理设置。')).toBeInTheDocument();
    expect(within(videoRow as HTMLElement).queryByText(/失败：/)).not.toBeInTheDocument();
  });

  it('discards a previous model-list result after the saved connection revision changes', async () => {
    const original = { ...configs[0], revision: 1 };
    const updated = { ...original, revision: 2, model: 'replacement-model', updatedAt: '2026-11-16T01:00:00.000Z' };
    const api = renderSection({ savedConfigs: [original] });
    api.testConnection.mockResolvedValue({ provider: 'openai-compatible', durationMs: 73, model: original.model, modelAvailable: true, modelCount: 8 });
    await waitForSavedConfigs();
    fireEvent.click(screen.getByRole('button', { name: '测试 主模型 的连接' }));
    expect(await screen.findByText('模型已列出 · 73 ms（未验证生成能力）')).toBeVisible();
    api.list.mockResolvedValue([updated]);
    api.update.mockResolvedValue(updated);
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'replacement-model' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await screen.findByText('replacement-model');
    await waitFor(() => expect(screen.queryByText('模型已列出 · 73 ms（未验证生成能力）')).not.toBeInTheDocument());
    expect(screen.getByText('尚未测试')).toBeVisible();
  });

  it('warns when the selected model is absent from the provider model list', async () => {
    const api = renderSection({ savedConfigs: configs.slice(0, 1) });
    api.testConnection.mockResolvedValue({
      provider: 'openai-compatible', durationMs: 91, model: 'model-luna', modelAvailable: false, modelCount: 8,
    });
    await waitForSavedConfigs();

    fireEvent.click(screen.getByRole('button', { name: '测试 主模型 的连接' }));
    expect(await screen.findByText('连接正常，但目标模型不在列表中（共 8 个模型）')).toBeInTheDocument();
  });
});
