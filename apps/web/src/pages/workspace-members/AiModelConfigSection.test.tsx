import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PlatformDataProvider } from '../../services/data/platform-data-provider';
import type { PlatformDataClient } from '../../services/data/platform-data-client';
import { AiModelConfigSection } from './AiModelConfigSection';

const modelIds = ['model-luna', 'model-sol', 'model-terra', 'model-astra', 'model-five', 'model-six', 'model-seven'];

function renderSection(models = modelIds) {
  const aiModels = {
    list: vi.fn().mockResolvedValue([]),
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
    renderSection([]);
    fireEvent.click(screen.getByRole('button', { name: '测试拉取模型' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '测试拉取模型' })).toBeEnabled());
    expect(screen.getByRole('textbox', { name: '模型' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '模型' })).not.toBeInTheDocument();
  });
});
