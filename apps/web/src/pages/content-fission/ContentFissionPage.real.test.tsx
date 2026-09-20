import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const versionMock = vi.fn();
const createMock = vi.fn();
const getMock = vi.fn();

vi.mock('../../services/api-client', () => ({
  apiMode: 'server' as const,
  apiClient: {
    generationTasks: {
      create: (...args: unknown[]) => createMock(...args),
      get: (...args: unknown[]) => getMock(...args),
      versions: (...args: unknown[]) => versionMock(...args),
    },
    content: {
      generate: vi.fn(async () => []),
    },
  },
}));

const { ContentFissionPage } = await import('./ContentFissionPage');

function baseTask(overrides: Record<string, unknown>) {
  return { progress: 100, createdAt: '', updatedAt: '', ...overrides };
}

describe('ContentFissionPage 真实大模型链路', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('把分镜任务的结构化输出渲染到页面', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-storyboard', type: 'storyboard', status: 'queued', progress: 0 }));
    getMock.mockResolvedValue(baseTask({ id: 'task-storyboard', type: 'storyboard', status: 'succeeded' }));
    versionMock.mockResolvedValue([{
      id: 'v2', taskId: 'task-storyboard', version: 2, inputAssetIds: [], outputAssetIds: [], createdAt: '',
      parameters: {
        aiStructuredOutput: {
          title: '实测分镜',
          durationSeconds: 30,
          shots: [{ index: 1, timeRange: '0-3s', visual: '产品特写', voiceover: '先看这里' }],
          musicSuggestion: '轻快音乐',
          publishCopy: '真实发布文案',
        },
      },
    }]);

    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId="v1" onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));

    await waitFor(() => expect(screen.getByTestId('content.storyboard.detail')).toBeInTheDocument());
    expect(screen.getByText(/实测分镜/)).toBeInTheDocument();
    expect(screen.getByText(/真实发布文案/)).toBeInTheDocument();
  });

  it('把单帧分析结构化输出回填到分析表单', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-frame', type: 'frame-analysis', status: 'queued', progress: 0 }));
    getMock.mockResolvedValue(baseTask({ id: 'task-frame', type: 'frame-analysis', status: 'succeeded' }));
    versionMock.mockResolvedValue([{
      id: 'v1', taskId: 'task-frame', version: 1, inputAssetIds: [], outputAssetIds: [], createdAt: '',
      parameters: {
        aiStructuredOutput: {
          scene: 'AI 识别场景', person: 'AI 识别人物', product: 'AI 识别商品', mood: 'AI 识别情绪',
          hook: 'AI 钩子', audience: 'AI 人群', direction: 'AI 方向', reason: 'AI 理由',
        },
      },
    }]);

    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId="v1" onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={vi.fn()} onPushToAdflow={vi.fn()} />);
    fireEvent.click(screen.getByTestId('content.frame.analyze'));

    await waitFor(() => expect(screen.getByDisplayValue('AI 识别场景')).toBeInTheDocument());
    expect(screen.getByDisplayValue('AI 钩子')).toBeInTheDocument();
  });

  it('空版本或非结构化输出时安全降级，不写入伪造内容', async () => {
    createMock.mockResolvedValue(baseTask({ id: 'task-empty', type: 'storyboard', status: 'queued', progress: 0 }));
    getMock.mockResolvedValue(baseTask({ id: 'task-empty', type: 'storyboard', status: 'succeeded' }));
    versionMock.mockResolvedValue([]);

    const notify = vi.fn();
    render(<ContentFissionPage count={3} approved={false} productId="p1" videoId="v1" onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={notify} onPushToAdflow={vi.fn()} />);
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));

    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringContaining('未返回结构化内容')));
    expect(screen.queryByTestId('content.storyboard.detail')).not.toBeInTheDocument();
  });
});
