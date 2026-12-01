import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PromptManagementPage } from './PromptManagementPage';
import type { PromptTemplate } from '../../features/workspace/types';

const promptTemplate: PromptTemplate = {
  id: 'p1',
  workspaceId: 'ws-1',
  name: '产品卖点口播',
  kind: 'product-video',
  description: null,
  status: 'active',
  createdBy: 'u1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  latestVersion: {
    id: 'pv1', workspaceId: 'ws-1', templateId: 'p1', version: 1,
    systemPrompt: '你是口播写手。', userPrompt: '为 {{productName}} 写口播。',
    variables: ['productName'], changelog: '初始版本', createdBy: 'u1', createdAt: '2026-01-01T00:00:00.000Z',
  },
};

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  createVersion: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('../../services/data/platform-data-client', () => ({
  platformDataClient: {
    prompts: mocks,
  },
}));

describe('PromptManagementPage', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.list.mockResolvedValue([promptTemplate]);
    mocks.get.mockImplementation(async (id: string) => ({ ...promptTemplate, id }));
    mocks.update.mockResolvedValue({ ...promptTemplate, status: 'archived' });
    mocks.createVersion.mockResolvedValue({ ...promptTemplate.latestVersion! });
    mocks.remove.mockResolvedValue({ deleted: true, id: 'p1' });
  });

  it('renders prompt templates from the data client', async () => {
    render(<PromptManagementPage />);
    await waitFor(() => expect(screen.getAllByText('产品卖点口播').length).toBeGreaterThan(0));
    expect(screen.getAllByText('成品视频').length).toBeGreaterThan(0);
    expect(await screen.findByDisplayValue('你是口播写手。')).toBeInTheDocument();
  });

  it.each(['resolve', 'reject'] as const)('ignores stale list %s after a filter change', async (outcome) => {
    const old = deferred<PromptTemplate[]>();
    mocks.list.mockReturnValueOnce(old.promise).mockResolvedValue([]);
    render(<PromptManagementPage />);
    fireEvent.change(screen.getByTestId('prompt.filter.status'), { target: { value: 'archived' } });
    await screen.findByText('已加载 0 个模板');
    await act(async () => { if (outcome === 'resolve') old.resolve([promptTemplate]); else old.reject(new Error('old failure')); });
    expect(screen.queryByRole('button', { name: /产品卖点口播/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('已加载 0 个模板')).toBeInTheDocument();
  });

  it('does not clear loading when an obsolete request settles before the current one', async () => {
    const old = deferred<PromptTemplate[]>(), current = deferred<PromptTemplate[]>();
    mocks.list.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    render(<PromptManagementPage />);
    fireEvent.change(screen.getByTestId('prompt.filter.kind'), { target: { value: 'review' } });
    await act(async () => old.resolve([promptTemplate]));
    expect(screen.getByText('加载中')).toBeInTheDocument();
    await act(async () => current.resolve([]));
    expect(screen.getByText('已加载 0 个模板')).toBeInTheDocument();
  });

  it('refreshes the current filters after an archive finishes, not its captured filters', async () => {
    const update = deferred<PromptTemplate>();
    mocks.update.mockReturnValueOnce(update.promise);
    mocks.list.mockResolvedValueOnce([promptTemplate]).mockResolvedValue([]);
    render(<PromptManagementPage />);
    fireEvent.click(await screen.findByRole('button', { name: '归档模板' }));
    fireEvent.change(screen.getByTestId('prompt.filter.kind'), { target: { value: 'review' } });
    fireEvent.change(screen.getByTestId('prompt.filter.status'), { target: { value: 'active' } });
    await act(async () => update.resolve({ ...promptTemplate, status: 'archived' }));
    expect(mocks.list).toHaveBeenLastCalledWith({ kind: 'review', status: 'active', empty: false });
    expect(screen.queryByRole('button', { name: /产品卖点口播/ })).not.toBeInTheDocument();
  });

  it('does not fetch a mutation refresh after unmount', async () => {
    const update = deferred<PromptTemplate>();
    mocks.update.mockReturnValueOnce(update.promise);
    const view = render(<PromptManagementPage />);
    fireEvent.click(await screen.findByRole('button', { name: '归档模板' }));
    view.unmount();
    await act(async () => update.resolve({ ...promptTemplate, status: 'archived' }));
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it('creates a prompt template from the form', async () => {
    mocks.list.mockResolvedValueOnce([promptTemplate]).mockResolvedValueOnce([{ ...promptTemplate, id: 'p2', name: '新模板' }]);
    mocks.create.mockResolvedValue({ ...promptTemplate, id: 'p2', name: '新模板' });
    render(<PromptManagementPage />);
    fireEvent.click(screen.getByRole('button', { name: '新建模板' }));
    fireEvent.change(screen.getByRole('textbox', { name: '模板名称' }), { target: { value: '新模板' } });
    fireEvent.click(screen.getByRole('button', { name: '创建模板' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByText('新模板').length).toBeGreaterThan(0));
  });

  it('archives an active prompt template', async () => {
    render(<PromptManagementPage />);
    await waitFor(() => expect(screen.getAllByText('产品卖点口播').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: '归档模板' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('p1', { status: 'archived' }));
  });

  it('creates a new prompt version', async () => {
    render(<PromptManagementPage />);
    await waitFor(() => expect(screen.getAllByText('产品卖点口播').length).toBeGreaterThan(0));
    fireEvent.change(await screen.findByRole('textbox', { name: '提示词内容' }), { target: { value: '为 {{productName}} 写更强文案' } });
    await screen.findByDisplayValue('你是口播写手。');
    fireEvent.click(screen.getByRole('button', { name: '保存新版本' }));
    await waitFor(() => expect(mocks.createVersion).toHaveBeenCalledWith('p1', expect.objectContaining({ userPrompt: '为 {{productName}} 写更强文案' })));
  });

  it('deletes a prompt template', async () => {
    mocks.list.mockResolvedValueOnce([promptTemplate]).mockResolvedValueOnce([]);
    render(<PromptManagementPage />);
    await waitFor(() => expect(screen.getAllByText('产品卖点口播').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: '删除模板' }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('p1'));
  });

  it('loads full versions when list rows contain no prompt body', async () => {
    mocks.list.mockResolvedValue([{ ...promptTemplate, latestVersion: undefined }]);
    mocks.get.mockResolvedValue({ ...promptTemplate, latestVersion: undefined, versions: [
      { ...promptTemplate.latestVersion!, version: 2, systemPrompt: '完整第二版', userPrompt: '完整用户正文', variables: ['audience'] },
      promptTemplate.latestVersion!,
    ] });
    render(<PromptManagementPage />);
    expect(await screen.findByDisplayValue('完整第二版')).toBeInTheDocument();
    expect(screen.getByDisplayValue('完整用户正文')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('变量定义')).toHaveValue(JSON.stringify(['audience'], null, 2)));
    expect(screen.getAllByText('v2')).toHaveLength(2);
  });

  it('refreshes detail after version creation', async () => {
    mocks.get.mockResolvedValueOnce(promptTemplate).mockResolvedValue({ ...promptTemplate, latestVersion: { ...promptTemplate.latestVersion!, version: 2, systemPrompt: '新版正文' } });
    render(<PromptManagementPage />);
    await screen.findByDisplayValue('你是口播写手。');
    fireEvent.click(screen.getByRole('button', { name: '保存新版本' }));
    expect(await screen.findByDisplayValue('新版正文')).toBeInTheDocument();
  });

  it('shows a retryable detail error without presenting list summaries as content', async () => {
    mocks.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(promptTemplate);
    render(<PromptManagementPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('模板详情加载失败');
    expect(screen.queryByDisplayValue('你是口播写手。')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByDisplayValue('你是口播写手。')).toBeInTheDocument();
  });
  it('shows only one editor with collapsed advanced settings and no permanent create form', async () => {
    render(<PromptManagementPage />);
    await screen.findByDisplayValue('为 {{productName}} 写口播。');
    expect(screen.getAllByRole('textbox', { name: '提示词内容' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '创建模板' })).not.toBeInTheDocument();
    expect(screen.getByText('高级设置').closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByLabelText('版本记录')).not.toBeInTheDocument();
  });

  it('preserves system prompt and structured variable definitions when saving only user content', async () => {
    const variables = [{ name: 'productName', required: true, description: '商品名称' }, 'legacy'];
    mocks.get.mockResolvedValue({ ...promptTemplate, latestVersion: { ...promptTemplate.latestVersion!, variables } });
    render(<PromptManagementPage />);
    const content = await screen.findByRole('textbox', { name: '提示词内容' });
    await waitFor(() => expect(content).toHaveValue('为 {{productName}} 写口播。'));
    fireEvent.change(content, { target: { value: '{{productName}} 面向 {{ audience }}' } });
    fireEvent.click(screen.getByRole('button', { name: '保存新版本' }));
    await waitFor(() => expect(mocks.createVersion).toHaveBeenCalledWith('p1', {
      systemPrompt: '你是口播写手。', userPrompt: '{{productName}} 面向 {{ audience }}', variables: [...variables, 'audience'], changelog: undefined,
    }));
  });

  it('restores historical content to the editor without writing until save', async () => {
    mocks.get.mockResolvedValue({ ...promptTemplate, latestVersion: { ...promptTemplate.latestVersion!, id: 'pv2', version: 2, userPrompt: '最新正文' }, versions: [promptTemplate.latestVersion!] });
    render(<PromptManagementPage />);
    await screen.findByDisplayValue('最新正文');
    fireEvent.click(screen.getByRole('button', { name: '版本记录' }));
    const rows = screen.getByLabelText('版本记录').querySelectorAll(':scope > details');
    fireEvent.click(rows[1].querySelector('summary')!);
    fireEvent.click(rows[1].querySelector('button')!);
    expect(screen.getByRole('textbox', { name: '提示词内容' })).toHaveValue('为 {{productName}} 写口播。');
    expect(mocks.createVersion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存新版本' }));
    await waitFor(() => expect(mocks.createVersion).toHaveBeenCalledWith('p1', expect.objectContaining({ changelog: '恢复自 v1' })));
  });

  it('retains failed edits and prevents invalid variable definitions from being saved', async () => {
    mocks.createVersion.mockRejectedValueOnce(new Error('offline'));
    render(<PromptManagementPage />);
    await screen.findByDisplayValue('为 {{productName}} 写口播。');
    fireEvent.change(screen.getByRole('textbox', { name: '提示词内容' }), { target: { value: '未保存草稿' } });
    fireEvent.click(screen.getByRole('button', { name: '保存新版本' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存提示词失败');
    expect(screen.getByRole('textbox', { name: '提示词内容' })).toHaveValue('未保存草稿');
    fireEvent.click(screen.getByText('高级设置'));
    fireEvent.change(screen.getByLabelText('变量定义'), { target: { value: '{invalid' } });
    expect(screen.getByRole('button', { name: '保存新版本' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('变量定义'), { target: { value: '[]' } });
    expect(screen.getByRole('button', { name: '保存新版本' })).toBeEnabled();
  });

  it('protects dirty drafts when leaving the workflow', async () => {
    const { prepareWorkflowLeave } = await import('../../services/workflow-leave-guard');
    const view = render(<PromptManagementPage />);
    await screen.findByDisplayValue('为 {{productName}} 写口播。');
    fireEvent.change(screen.getByRole('textbox', { name: '提示词内容' }), { target: { value: '未保存草稿' } });
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await expect(prepareWorkflowLeave()).rejects.toThrow('修改尚未保存');
    expect(screen.getByRole('textbox', { name: '提示词内容' })).toHaveValue('未保存草稿');
    view.unmount();
    await expect(prepareWorkflowLeave()).resolves.toBeUndefined();
  });

  it('keeps dirty content when switching is cancelled and filters templates by name', async () => {
    render(<PromptManagementPage />);
    await screen.findByDisplayValue('为 {{productName}} 写口播。');
    fireEvent.change(screen.getByRole('textbox', { name: '提示词内容' }), { target: { value: '保留草稿' } });
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '新建模板' }));
    expect(screen.getByRole('textbox', { name: '提示词内容' })).toHaveValue('保留草稿');
    fireEvent.change(screen.getByRole('textbox', { name: '搜索模板' }), { target: { value: '不存在的模板' } });
    expect(screen.getByText('没有匹配的模板')).toBeInTheDocument();
  });
});
