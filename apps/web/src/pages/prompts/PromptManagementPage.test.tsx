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
    expect(await screen.findByText('你是口播写手。')).toBeInTheDocument();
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
    fireEvent.change(screen.getAllByRole('textbox', { name: '用户提示词' })[0], { target: { value: '为 {{productName}} 写更强文案' } });
    await screen.findByText('你是口播写手。');
    fireEvent.click(screen.getByRole('button', { name: '创建新版本' }));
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
    expect(await screen.findByText('完整第二版')).toBeInTheDocument();
    expect(screen.getByText('完整用户正文')).toBeInTheDocument();
    expect(screen.getByText('audience')).toBeInTheDocument();
    expect(screen.getByText('v2')).toBeInTheDocument();
  });

  it('refreshes detail after version creation', async () => {
    mocks.get.mockResolvedValueOnce(promptTemplate).mockResolvedValue({ ...promptTemplate, latestVersion: { ...promptTemplate.latestVersion!, version: 2, systemPrompt: '新版正文' } });
    render(<PromptManagementPage />);
    await screen.findByText('你是口播写手。');
    fireEvent.click(screen.getByRole('button', { name: '创建新版本' }));
    expect(await screen.findByText('新版正文')).toBeInTheDocument();
  });

  it('shows a retryable detail error without presenting list summaries as content', async () => {
    mocks.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(promptTemplate);
    render(<PromptManagementPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('模板详情加载失败');
    expect(screen.queryByText('你是口播写手。')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('你是口播写手。')).toBeInTheDocument();
  });
});
