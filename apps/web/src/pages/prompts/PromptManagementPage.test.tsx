import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue([promptTemplate]);
    mocks.update.mockResolvedValue({ ...promptTemplate, status: 'archived' });
    mocks.createVersion.mockResolvedValue({ ...promptTemplate.latestVersion! });
    mocks.remove.mockResolvedValue({ deleted: true, id: 'p1' });
  });

  it('renders prompt templates from the data client', async () => {
    render(<PromptManagementPage />);
    await waitFor(() => expect(screen.getAllByText('产品卖点口播').length).toBeGreaterThan(0));
    expect(screen.getAllByText('成品视频').length).toBeGreaterThan(0);
    expect(screen.getByText('你是口播写手。')).toBeInTheDocument();
  });

  it('creates a prompt template from the form', async () => {
    mocks.list.mockResolvedValueOnce([promptTemplate]).mockResolvedValueOnce([{ ...promptTemplate, id: 'p2', name: '新模板' }]);
    mocks.create.mockResolvedValue({ ...promptTemplate, id: 'p2', name: '新模板' });
    render(<PromptManagementPage />);
    fireEvent.change(screen.getByRole('textbox', { name: '模板名称' }), { target: { value: '新模板' } });
    fireEvent.click(screen.getByRole('button', { name: '＋ 新建模板' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(screen.getAllByText('新模板').length).toBeGreaterThan(0);
  });

  it('archives an active prompt template', async () => {
    render(<PromptManagementPage />);
    await waitFor(() => expect(screen.getAllByText('产品卖点口播').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: '归档模板' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('p1', { status: 'archived' }));
  });

  it('creates a new prompt version', async () => {
    render(<PromptManagementPage />);
    await waitFor(() => expect(screen.getAllByText('产品卖点口播').length).toBeGreaterThan(0));
    fireEvent.change(screen.getAllByRole('textbox', { name: '用户提示词' })[0], { target: { value: '为 {{productName}} 写更强文案' } });
    fireEvent.click(screen.getByRole('button', { name: '创建新版本' }));
    await waitFor(() => expect(mocks.createVersion).toHaveBeenCalledWith('p1', expect.objectContaining({ userPrompt: '为 {{productName}} 写更强文案' })));
  });

  it('deletes a prompt template', async () => {
    mocks.list.mockResolvedValueOnce([promptTemplate]).mockResolvedValueOnce([]);
    render(<PromptManagementPage />);
    await waitFor(() => expect(screen.getAllByText('产品卖点口播').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: '删除模板' }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('p1'));
  });
});
