import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CapabilityModelForm } from './CapabilityModels';
import type { PlatformAiCapabilityConfig } from '../../features/workspace/types';

const api = vi.hoisted(() => ({ save: vi.fn(), testConnection: vi.fn() }));
vi.mock('../../services/data/platform-data-client', () => ({ platformDataClient: { admin: { aiCapabilities: { save: api.save } }, aiModels: { testConnection: api.testConnection } } }));

const bound: PlatformAiCapabilityConfig = {
  capability: 'speech', configured: true, enabled: true, baseUrl: 'https://gateway.invalid', model: 'speech-model',
  voice: 'saved-voice', hasApiKey: true, apiKeyMasked: '********', sourceConfigId: 'saved-source', sourceName: 'Saved source',
  sourceStatus: 'bound', sourceRevision: 1, configUpdatedAt: '2026-11-16T00:00:00Z',
  sources: [{ id: 'saved-source', name: 'Saved source', model: 'speech-model', baseUrl: 'https://gateway.invalid', voice: 'saved-voice', hasApiKey: true, usable: true, revision: 1 }],
};

function setup(config = bound) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onSaved = vi.fn();
  const view = render(<QueryClientProvider client={client}><CapabilityModelForm config={config} onSaved={onSaved} /></QueryClientProvider>);
  return { ...view, update: (next: PlatformAiCapabilityConfig) => view.rerender(<QueryClientProvider client={client}><CapabilityModelForm config={next} onSaved={onSaved} /></QueryClientProvider>) };
}

describe('persisted source binding', () => {
  it.each([
    ['reference_image_edit', '图片优化'],
  ] as const)('saves the independently selected %s source', async (capability, title) => {
    setup({ ...bound, capability });
    fireEvent.click(screen.getByRole('button', { name: '保存' + title }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith(capability, { enabled: true, sourceConfigId: 'saved-source' }));
  });
  beforeEach(() => {
    vi.resetAllMocks();
    api.save.mockResolvedValue({ saved: true, config: bound });
  });
  it('restores the saved selection and saves a reference rather than copied secrets', async () => {
    setup();
    expect(screen.getByLabelText('已有模型连接')).toHaveValue('saved-source');
    expect(screen.getByLabelText('模型 ID')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('API Key')).toHaveValue('已配置 · 不显示密钥');
    fireEvent.click(screen.getByRole('button', { name: '保存配音合成' }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('speech', { enabled: true, sourceConfigId: 'saved-source', voice: 'saved-voice' }));
  });
  it('updates readonly fields after source edits without resetting an unsaved voice draft', () => {
    const view = setup();
    fireEvent.change(screen.getByLabelText('音色 ID'), { target: { value: 'draft-voice' } });
    view.update({ ...bound, model: 'new-model', sourceRevision: 2, sources: [{ ...bound.sources![0], model: 'new-model', revision: 2 }] });
    expect(screen.getByLabelText('模型 ID')).toHaveValue('new-model');
    expect(screen.getByLabelText('音色 ID')).toHaveValue('draft-voice');
    expect(screen.getByText(/已绑定.*v2/)).toBeVisible();
  });
  it('allows disabling an unavailable source but does not enable it as a valid connection', async () => {
    setup({ ...bound, sourceStatus: 'unavailable', sources: [] });
    expect(screen.getByRole('button', { name: '保存配音合成' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '保存配音合成' }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('speech', { enabled: false, voice: 'saved-voice' }));
  });
  it('uses a saved key for a read-only model-list check and invalidates results on source revision changes', async () => {
    api.testConnection.mockResolvedValue({ modelAvailable: false });
    const view = setup();
    fireEvent.click(screen.getByRole('button', { name: '检查模型列表' }));
    await screen.findByText('模型未列出（服务商可能支持别名）；未验证生成能力');
    expect(api.testConnection).toHaveBeenCalledWith('saved-source');
    expect(api.save).not.toHaveBeenCalled();
    view.update({ ...bound, sourceRevision: 2, sources: [{ ...bound.sources![0], revision: 2 }] });
    expect(screen.queryByText(/模型未列出/)).not.toBeInTheDocument();
  });
});
