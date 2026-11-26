import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformAdminPage } from './PlatformAdminPage';
import type { PlatformAiCapability, PlatformAiCapabilityConfig, PlatformAiCapabilityInput } from '../../features/workspace/types';

vi.mock('./AccountGovernance',()=>({AccountGovernance:()=>null}));
vi.mock('./TaskDiagnostics',()=>({TaskDiagnostics:()=>null}));
const allocateCredits = vi.hoisted(() => vi.fn());
vi.mock('../../services/billing-api', () => ({ billingRequest: allocateCredits }));

const api = vi.hoisted(() => ({ users: { list: vi.fn(), update: vi.fn() }, aiConfig: { get: vi.fn(), save: vi.fn() }, aiCapabilities: { list: vi.fn(), save: vi.fn() } }));
vi.mock('../../services/data/platform-data-client', () => ({ platformDataClient: { admin: api } }));

describe('platform administration controls', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
    HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
    allocateCredits.mockResolvedValue({ created: true });
    api.users.list.mockResolvedValue([{ id: 'user-1', email: 'direct@example.test', displayName: 'Direct user', role: 'brand_operator', createdAt: '2026-10-25T00:00:00Z', status: 'active', canUsePlatform: true, canGenerateVideo: true, videoGenerationLimit: 5, videoGenerationUsed: 2 }]);
    api.users.update.mockImplementation(async (id, input) => {
      const users = await api.users.list();
      const saved = { ...users.find((user: { id: string }) => user.id === id), ...input };
      api.users.list.mockResolvedValue(users.map((user: { id: string }) => user.id === id ? saved : user));
      return saved;
    });
    api.aiConfig.get.mockResolvedValue({ baseUrl: 'https://example.test/v1', model: 'shared-model', enabled: true, hasApiKey: true, apiKeyMasked: 'sk-t****1234' });
    api.aiConfig.save.mockResolvedValue({});
    api.aiCapabilities.list.mockResolvedValue(['storyboard', 'video_analysis', 'video_generation', 'transcription', 'speech', 'transcript_proofread'].map(capability => ({ capability, configured: true, sourceConfigId: capability + '-source', sourceStatus: 'bound', baseUrl: `https://${capability}.example.test/v1`, model: `${capability}-model`, enabled: true, hasApiKey: true, apiKeyMasked: '****', voice: 'zf_001' })));
    api.aiCapabilities.save.mockImplementation(async (capability: PlatformAiCapability, input: PlatformAiCapabilityInput) => {
      const previous = (await api.aiCapabilities.list()).find((item: PlatformAiCapabilityConfig) => item.capability === capability);
      const source = previous?.sources?.find((item: { id: string }) => item.id === input.sourceConfigId);
      return { saved: true, config: { ...previous, configured: true, ...input, ...(source ? { baseUrl: source.baseUrl, model: source.model, sourceStatus: 'bound' } : {}), voice: input.voice ?? previous.voice } };
    });
  });

  async function page(model = '') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<MemoryRouter><QueryClientProvider client={client}><PlatformAdminPage /></QueryClientProvider></MemoryRouter>);
    await screen.findByRole('button', { name: '查看 direct@example.test' });
    await waitFor(() => expect(screen.getByLabelText('模型')).toHaveValue('shared-model'));
    if (model) fireEvent.change(screen.getByLabelText('配置用途'), { target: { value: model } });
    return client;
  }

  it('refreshes workspace and role after returning to the administration page', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([{ ...first, workspaceId: 'old-workspace', workspaceName: 'Old workspace', role: 'tenant_admin' }]);
    await page();
    expect(screen.getAllByText('Old workspace').length).toBeGreaterThan(0);
    api.users.list.mockResolvedValue([{ ...first, workspaceId: 'new-workspace', workspaceName: 'New workspace', role: 'agency_operator' }]);
    try {
      act(() => focusManager.setFocused(false));
      act(() => focusManager.setFocused(true));
      await screen.findAllByText('New workspace');
      await waitFor(() => expect(screen.queryByText('Old workspace')).not.toBeInTheDocument());
      expect(screen.getAllByText('机构运营').length).toBeGreaterThan(0);
    } finally {
      act(() => focusManager.setFocused(undefined));
    }
  });

  it('uses enterprise time subscriptions without offering credit allocation', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([{ ...first, workspaceId: 'workspace-1' }]);
    await page();
    expect(screen.queryByText('已用 2 / 3')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '权限与额度' }));
    expect(screen.queryByLabelText('direct@example.test 视频生成上限')).not.toBeInTheDocument();
    expect(screen.getByText('全功能订阅')).toBeVisible();
    expect(screen.getByText(/平台不按任务扣点/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '分配算力' })).not.toBeInTheDocument();
    expect(allocateCredits).not.toHaveBeenCalled();
    expect(api.users.update).not.toHaveBeenCalled();
  });

  it('keeps the existing API key when no replacement is entered', async () => {
    await page('fallback');
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.aiConfig.save).toHaveBeenCalledWith({ baseUrl: 'https://example.test/v1', model: 'shared-model', enabled: true }));
  });

  it('shows configuration errors and prevents overwriting unloaded data', async () => {
    api.aiConfig.get.mockRejectedValue(new Error('Config unavailable'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<MemoryRouter><QueryClientProvider client={client}><PlatformAdminPage /></QueryClientProvider></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Config unavailable');
    fireEvent.change(screen.getByLabelText('配置用途'), { target: { value: 'fallback' } });
    expect(screen.getByRole('button', { name: '保存配置' })).toBeDisabled();
  });

  it('saves only the selected capability without copying model or credentials', async () => {
    await page('video_analysis');
    const form = within(await screen.findByRole('form', { name: '视频 AI 分析配置' }));
    expect(form.getByLabelText('模型 ID')).toHaveAttribute('readonly');
    fireEvent.click(form.getByRole('button', { name: '保存视频 AI 分析' }));
    await waitFor(() => expect(api.aiCapabilities.save).toHaveBeenCalledWith('video_analysis', { enabled: true }));
    expect(api.aiConfig.save).not.toHaveBeenCalled();
  });

  it('supports a separate voice while keeping shared credentials read-only', async () => {
    await page('speech');
    const form = within(await screen.findByRole('form', { name: '配音合成配置' }));
    fireEvent.change(form.getByLabelText('音色 ID'), { target: { value: 'voice-new' } });
    expect(form.getByLabelText(/API Key/)).toHaveAttribute('readonly');
    fireEvent.click(form.getByRole('button', { name: '保存配音合成' }));
    await waitFor(() => expect(api.aiCapabilities.save).toHaveBeenCalledWith('speech', { enabled: true, voice: 'voice-new' }));
    expect(form.getByLabelText(/API Key/)).toHaveValue('已配置 · 不显示密钥');
  });

  it('prefills existing connections without enabling sharing or requiring the secret again', async () => {
    api.aiCapabilities.list.mockResolvedValue([{ capability: 'video_generation', baseUrl: '', model: '', voice: 'zf_001', enabled: false, configured: false, hasApiKey: false, apiKeyMasked: '', suggestedSourceConfigId: 'video-id', sources: [
      { id: 'video-id', name: '已配置视频', baseUrl: 'https://video.test/v1', model: 'video-existing', voice: 'zf_001', hasApiKey: true },
      { id: 'other-id', name: '其他连接', baseUrl: 'https://other.test/v1', model: 'video-other', voice: 'zf_001', hasApiKey: true },
    ] }]);
    await page();
    fireEvent.change(screen.getByLabelText('配置用途'), { target: { value: 'video_generation' } });
    const form = within(await screen.findByRole('form', { name: '视频生成配置' }));
    expect(form.getByLabelText('已有模型连接')).toHaveValue('video-id');
    expect(form.getByLabelText('Base URL')).toHaveValue('https://video.test/v1');
    expect(form.getByLabelText('Base URL')).toHaveAttribute('readonly');
    expect(form.getByLabelText('模型 ID')).toHaveValue('video-existing');
    expect(form.getByRole('checkbox')).not.toBeChecked();
    expect(api.aiCapabilities.save).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('checkbox'));
    expect(form.getByLabelText(/API Key/)).not.toBeRequired();
    fireEvent.click(form.getByRole('button', { name: '保存视频生成' }));
    await waitFor(() => expect(api.aiCapabilities.save).toHaveBeenCalledWith('video_generation', { enabled: true, sourceConfigId: 'video-id' }));
    await waitFor(() => expect(form.getByRole('button', { name: '保存视频生成' })).toBeEnabled());
    fireEvent.change(form.getByLabelText('已有模型连接'), { target: { value: 'other-id' } });
    expect(form.getByLabelText('Base URL')).toHaveValue('https://other.test/v1');
    expect(form.getByLabelText('模型 ID')).toHaveValue('video-other');
    fireEvent.change(form.getByLabelText('已有模型连接'), { target: { value: '' } });
    expect(form.getByLabelText('Base URL')).toHaveValue('');
    expect(form.getByLabelText(/API Key/)).not.toBeRequired();
  });

  it('updates the count, picker and saved status together on enable and disable without a refetch', async () => {
    const initial = (await api.aiCapabilities.list()).map((config: PlatformAiCapabilityConfig) => ({ ...config, configured: true, enabled: false }));
    api.aiCapabilities.list.mockResolvedValue(initial);
    await page('speech');
    fireEvent.change(screen.getByLabelText('音色 ID'), { target: { value: 'unsaved-voice' } });
    const picker = screen.getByLabelText('配置用途');
    fireEvent.change(picker, { target: { value: 'storyboard' } });
    const form = within(screen.getByRole('form', { name: '分镜脚本生成配置' }));
    const calls = api.aiCapabilities.list.mock.calls.length;
    let complete!: (value: { saved: boolean; config: PlatformAiCapabilityConfig }) => void;
    api.aiCapabilities.save.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    fireEvent.click(form.getByRole('checkbox'));
    expect(form.getByText(/启用待保存/)).toBeVisible();
    expect(screen.getByText('0 / 6 项专用共享已启用')).toBeVisible();
    fireEvent.click(form.getByRole('button', { name: '保存分镜脚本生成' }));
    await waitFor(() => expect(form.getByRole('button')).toBeDisabled());
    expect(screen.getByText('0 / 6 项专用共享已启用')).toBeVisible();
    await act(async () => complete({ saved: true, config: { ...initial[0], enabled: true } }));
    await waitFor(() => expect(form.getByRole('status')).toHaveTextContent('已保存并启用'));
    expect(screen.getByText('1 / 6 项专用共享已启用')).toBeVisible();
    expect(within(picker).getByRole('option', { name: '分镜脚本生成 · 已启用' })).toBeInTheDocument();
    expect(form.getByText(/专用共享已启用/)).not.toHaveTextContent('待保存');
    expect(form.getByRole('checkbox')).toBeChecked();
    expect(api.aiCapabilities.list).toHaveBeenCalledTimes(calls);
    fireEvent.click(form.getByRole('checkbox'));
    expect(form.getByText(/停用待保存/)).toBeVisible();
    fireEvent.click(form.getByRole('button'));
    await waitFor(() => expect(form.getByRole('status')).toHaveTextContent('已保存并停用'));
    expect(screen.getByText('0 / 6 项专用共享已启用')).toBeVisible();
    expect(within(picker).getByRole('option', { name: '分镜脚本生成 · 未启用' })).toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'speech' } });
    expect(screen.getByLabelText('音色 ID')).toHaveValue('unsaved-voice');
  });

  it('does not let a refresh started before saving restore the old disabled status', async () => {
    const initial = (await api.aiCapabilities.list()).map((config: PlatformAiCapabilityConfig) => ({ ...config, configured: true, enabled: false }));
    api.aiCapabilities.list.mockResolvedValue(initial);
    const client = await page('storyboard');
    let finishRefresh!: (value: PlatformAiCapabilityConfig[]) => void;
    api.aiCapabilities.list.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    let refresh!: Promise<void>;
    act(() => { refresh = client.refetchQueries({ queryKey: ['platform-admin-ai-capabilities'] }); });
    const form = within(screen.getByRole('form', { name: '分镜脚本生成配置' }));
    fireEvent.click(form.getByRole('checkbox'));
    fireEvent.click(form.getByRole('button'));
    await waitFor(() => expect(form.getByRole('status')).toHaveTextContent('已保存并启用'));
    await act(async () => { finishRefresh(initial); await refresh; });
    expect(screen.getByText('1 / 6 项专用共享已启用')).toBeVisible();
    expect(form.getByRole('checkbox')).toBeChecked();
    expect(client.getQueryData<PlatformAiCapabilityConfig[]>(['platform-admin-ai-capabilities'])?.[0].enabled).toBe(true);
  });

  it('does not overwrite a saved platform model with a suggested workspace model', async () => {
    api.aiCapabilities.list.mockResolvedValue([{ capability: 'speech', baseUrl: 'https://shared.test/v1', model: 'saved-speech', voice: 'saved-voice', enabled: true, configured: true, hasApiKey: true, apiKeyMasked: '****', suggestedSourceConfigId: 'audio-id', sources: [
      { id: 'audio-id', name: '语音网关', baseUrl: 'http://127.0.0.1:8001/v1', model: 'kokoro-zh', voice: 'zf_001', hasApiKey: true },
    ] }]);
    await page();
    fireEvent.change(screen.getByLabelText('配置用途'), { target: { value: 'speech' } });
    const form = within(await screen.findByRole('form', { name: '配音合成配置' }));
    expect(form.getByLabelText('已有模型连接')).toHaveValue('');
    expect(form.getByLabelText('模型 ID')).toHaveValue('saved-speech');
    fireEvent.change(form.getByLabelText('已有模型连接'), { target: { value: 'audio-id' } });
    expect(form.getByLabelText('模型 ID')).toHaveValue('kokoro-zh');
    expect(form.getByLabelText('音色 ID')).toHaveValue('saved-voice');
    fireEvent.click(form.getByRole('checkbox'));
    fireEvent.click(form.getByRole('button', { name: '保存配音合成' }));
    await waitFor(() => expect(api.aiCapabilities.save).toHaveBeenCalledWith('speech', { voice: 'saved-voice', enabled: false, sourceConfigId: 'audio-id' }));
  });

  it('retains the sharing draft and shows import errors for retry', async () => {
    api.aiCapabilities.save.mockRejectedValue(new Error('所选模型连接已停用'));
    await page('video_generation');
    const form = within(await screen.findByRole('form', { name: '视频生成配置' }));
    fireEvent.click(form.getByRole('checkbox'));
    fireEvent.click(form.getByRole('button'));
    await waitFor(() => expect(form.getByRole('status')).toHaveTextContent('所选模型连接已停用'));
    expect(form.getByRole('checkbox')).not.toBeChecked();
    expect(form.getByRole('button')).toBeEnabled();
    expect(screen.getByText('6 / 6 项专用共享已启用')).toBeVisible();
    expect(screen.getByRole('option', { name: '视频生成 · 已启用' })).toBeInTheDocument();
  });

  it('collapses models by default and preserves independent drafts across purpose switches', async () => {
    await page();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    const picker = screen.getByLabelText('配置用途');
    fireEvent.change(picker, { target: { value: 'speech' } });
    const speech = within(screen.getByRole('form', { name: '配音合成配置' }));
    fireEvent.change(speech.getByLabelText('音色 ID'), { target: { value: 'draft-voice' } });
    expect(speech.getByLabelText(/API Key/)).toHaveAttribute('readonly');
    fireEvent.click(speech.getByRole('checkbox'));
    fireEvent.change(picker, { target: { value: 'fallback' } });
    expect(screen.getAllByRole('form')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'draft-fallback' } });
    fireEvent.change(picker, { target: { value: '' } });
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'speech' } });
    expect(speech.getByLabelText('音色 ID')).toHaveValue('draft-voice');
    expect(speech.getByLabelText(/API Key/)).toHaveValue('已配置 · 不显示密钥');
    expect(speech.getByRole('checkbox')).not.toBeChecked();
    fireEvent.change(picker, { target: { value: 'fallback' } });
    expect(screen.getByLabelText('模型')).toHaveValue('draft-fallback');
    expect(api.aiConfig.save).not.toHaveBeenCalled();
    expect(api.aiCapabilities.save).not.toHaveBeenCalled();
  });

  it('combines user search, status and role filters without changing policies', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([first,
      { ...first, id: 'user-2', email: 'agency@example.test', displayName: 'Second', workspaceName: 'Video Studio', role: 'agency_operator', status: 'suspended' },
      { ...first, id: 'user-3', email: 'admin@example.test', displayName: 'Admin', role: 'platform_admin' },
    ]);
    await page();
    const roleFilter = within(screen.getByLabelText('筛选用户角色'));
    expect(roleFilter.queryByRole('option', { name: '创作者' })).not.toBeInTheDocument();
    expect(roleFilter.getByRole('option', { name: '品牌运营' })).toBeInTheDocument();
    const table = within(screen.getByRole('region', { name: '用户权限列表' }));
    fireEvent.change(screen.getByLabelText('搜索用户'), { target: { value: 'VIDEO STUDIO' } });
    expect(table.getAllByRole('row')).toHaveLength(2);
    expect(table.getByText('agency@example.test')).toBeVisible();
    expect(table.queryByText('direct@example.test')).not.toBeInTheDocument();
    expect(table.queryByText('admin@example.test')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('筛选账号状态'), { target: { value: 'active' } });
    expect(table.getByText('没有符合条件的用户')).toBeVisible();
    expect(table.queryByText('agency@example.test')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('筛选账号状态'), { target: { value: 'suspended' } });
    fireEvent.change(screen.getByLabelText('筛选用户角色'), { target: { value: 'agency_operator' } });
    expect(table.getAllByRole('row')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(table.getAllByRole('row')).toHaveLength(4);
    expect(screen.getByLabelText('搜索用户')).toHaveValue('');
    expect(api.users.update).not.toHaveBeenCalled();
  });

  it('excludes nonmatching rows from the DOM for each filter and keeps unsaved drafts', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([first,
      { ...first, id: 'user-2', email: 'agency@example.test', displayName: 'Agency', role: 'agency_operator', status: 'suspended' },
      { ...first, id: 'user-3', email: 'admin@example.test', displayName: 'Admin', role: 'platform_admin' },
    ]);
    await page();
    fireEvent.click(screen.getByRole('tab', { name: '权限与额度' }));
    const table = within(screen.getByRole('region', { name: '用户权限列表' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'direct@example.test 视频生成' }));
    fireEvent.change(screen.getByLabelText('筛选账号状态'), { target: { value: 'active' } });
    expect(table.queryByText('agency@example.test')).not.toBeInTheDocument();
    expect(table.getByText('direct@example.test')).toBeVisible();
    fireEvent.change(screen.getByLabelText('筛选账号状态'), { target: { value: 'suspended' } });
    expect(table.queryByText('direct@example.test')).not.toBeInTheDocument();
    expect(table.queryByText('admin@example.test')).not.toBeInTheDocument();
    expect(table.getByText('agency@example.test')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    fireEvent.change(screen.getByLabelText('筛选用户角色'), { target: { value: 'platform_admin' } });
    expect(table.queryByText('direct@example.test')).not.toBeInTheDocument();
    expect(table.queryByText('agency@example.test')).not.toBeInTheDocument();
    expect(table.getByText('admin@example.test')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getByRole('checkbox', {name:'direct@example.test 视频生成'})).not.toBeChecked();
    expect(api.users.update).not.toHaveBeenCalled();
  });

  it('shows a compact directory and real account and workspace details', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([{ ...first, workspaceId: 'space-1', workspaceName: 'Video Studio' }]);
    await page();
    const table = within(screen.getByRole('region', { name: '用户权限列表' }));
    const detail = within(screen.getByRole('complementary', { name: '用户详情' }));
    expect(table.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(table.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '账号概览' })).toHaveAttribute('aria-selected', 'true');
    expect(detail.getByText('user-1')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '工作空间' }));
    expect(detail.getByText('Video Studio')).toBeVisible();
    expect(detail.getByText('space-1')).toBeVisible();
    expect(api.users.update).not.toHaveBeenCalled();
  });

  it('selects users from the name, email, row and view action without writing policies', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([first, { ...first, id: 'user-2', email: 'second@example.test', displayName: 'Second user' }]);
    await page();
    const table = within(screen.getByRole('region', { name: '用户权限列表' }));
    const selected = (email: string) => expect(table.getByRole('button', { name: `选择用户 ${email}` })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(table.getByText('second@example.test'));
    selected('second@example.test');
    expect(within(screen.getByRole('complementary', { name: '用户详情' })).getByRole('heading', { name: 'Second user' })).toBeVisible();
    fireEvent.click(table.getByRole('button', { name: '选择用户 direct@example.test' }));
    selected('direct@example.test');
    fireEvent.click(table.getByRole('button', { name: '选择用户 second@example.test' }).closest('tr')!);
    selected('second@example.test');
    fireEvent.click(table.getByRole('button', { name: '查看 direct@example.test' }));
    selected('direct@example.test');
    fireEvent.click(screen.getByRole('button', { name: '关闭用户详情' }));
    fireEvent.click(table.getByRole('button', { name: '选择用户 second@example.test' }));
    selected('second@example.test');
    expect(screen.getByRole('complementary', { name: '用户详情' })).toBeVisible();
    expect(api.users.update).not.toHaveBeenCalled();
  });

  it('keeps drafts separate when switching accounts and closing the detail', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([first, { ...first, id: 'user-2', email: 'second@example.test' }]);
    await page();
    fireEvent.click(screen.getByRole('button', { name: '编辑权限与额度' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'direct@example.test 视频生成' }));
    fireEvent.click(screen.getByRole('button', { name: '查看 second@example.test' }));
    expect(screen.getByLabelText('second@example.test 视频生成')).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'second@example.test 视频生成' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭用户详情' }));
    expect(screen.queryByRole('complementary', { name: '用户详情' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看 direct@example.test' }));
    expect(screen.getByLabelText('direct@example.test 视频生成')).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }));
    expect(screen.getByLabelText('direct@example.test 视频生成')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '查看 second@example.test' }));
    expect(screen.getByRole('checkbox', { name: 'second@example.test 视频生成' })).not.toBeChecked();
    expect(api.users.update).not.toHaveBeenCalled();
  });

  it('updates persisted account state only after explicit disable confirmation', async () => {
    await page();
    const table=within(screen.getByRole('region',{name:'用户权限列表'}));
    fireEvent.click(screen.getByRole('button',{name:'停用账号'}));
    expect(table.getByText('启用')).toBeVisible();
    expect(api.users.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'确认停用账号'}));
    await waitFor(()=>expect(table.getByText('已停用')).toBeVisible());
    expect(screen.getByText('可用账号').closest('div')).toHaveTextContent('0');
    expect(api.users.update).toHaveBeenCalledWith('user-1',expect.objectContaining({status:'suspended',reason:'安全风险',commandKey:expect.any(String)}));
  });

  it('retains the disable dialog and persisted state after an error', async () => {
    api.users.update.mockRejectedValue(new Error('不能停用当前管理员账号'));
    await page();
    fireEvent.click(screen.getByRole('button',{name:'停用账号'}));
    fireEvent.click(screen.getByRole('button',{name:'确认停用账号'}));
    await waitFor(()=>expect(screen.getAllByRole('alert').some(item=>item.textContent?.includes('不能停用当前管理员账号'))).toBe(true));
    expect(within(screen.getByRole('region',{name:'用户权限列表'})).getByText('启用')).toBeVisible();
    expect(screen.getByRole('button',{name:'确认停用账号'})).toBeEnabled();
  });

  it('searches user IDs and filters restricted accounts using persisted policies', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([first, { ...first, id: 'restricted-id', email: 'restricted@example.test', canUsePlatform: false }]);
    await page();
    const table = within(screen.getByRole('region', { name: '用户权限列表' }));
    fireEvent.change(screen.getByLabelText('搜索用户'), { target: { value: 'RESTRICTED-ID' } });
    expect(table.getAllByRole('row')).toHaveLength(2);
    expect(table.getByText('访问受限')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    fireEvent.change(screen.getByLabelText('筛选账号状态'), { target: { value: 'restricted' } });
    expect(table.getAllByRole('row')).toHaveLength(2);
    expect(table.queryByText('direct@example.test')).not.toBeInTheDocument();
  });

  it('supports keyboard navigation of the detail tabs', async () => {
    await page();
    const overview = screen.getByRole('tab', { name: '账号概览' });
    overview.focus();
    fireEvent.keyDown(overview, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '权限与额度' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: '权限与额度' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: '权限与额度' }), { key: 'End' });
    expect(screen.getByRole('tab', { name: '工作空间' })).toHaveFocus();
  });

  it('shows an empty directory without inventing an account', async () => {
    api.users.list.mockResolvedValue([]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<MemoryRouter><QueryClientProvider client={client}><PlatformAdminPage /></QueryClientProvider></MemoryRouter>);
    expect(await screen.findByText('暂无注册用户')).toBeVisible();
    expect(screen.queryByRole('complementary', { name: '用户详情' })).not.toBeInTheDocument();
  });

  it('paginates users, retains unsaved row drafts, and resets the page for filters', async () => {
    const first = (await api.users.list())[0];
    api.users.list.mockResolvedValue([first, ...Array.from({ length: 11 }, (_, index) => ({ ...first, id: 'extra-' + index, email: 'extra-' + index + '@example.test', displayName: 'Extra ' + index }))]);
    await page();
    fireEvent.click(screen.getByRole('tab', { name: '权限与额度' }));
    const table = within(screen.getByRole('region', { name: '用户权限列表' }));
    expect(table.getAllByRole('row')).toHaveLength(11);
    fireEvent.click(screen.getByRole('checkbox', { name: 'direct@example.test 视频生成' }));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(table.getAllByRole('row')).toHaveLength(3);
    expect(table.queryByText('direct@example.test')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(screen.getByRole('checkbox', { name: 'direct@example.test 视频生成' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    fireEvent.change(screen.getByLabelText('搜索用户'), { target: { value: 'direct@' } });
    expect(table.getAllByRole('row')).toHaveLength(2);
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'direct@example.test 视频生成' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    fireEvent.change(screen.getByLabelText('每页用户数'), { target: { value: '20' } });
    expect(table.getAllByRole('row')).toHaveLength(13);
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
    expect(api.users.update).not.toHaveBeenCalled();
  });
});
