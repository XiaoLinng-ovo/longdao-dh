import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FissionPipelinePanel } from './FissionPipelinePanel';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../services/fission-pipeline-api', () => ({ fissionPipelineApi: {
  request,
  diagnostic: vi.fn(async () => ({ ready: false, message: '测试语音服务', models: [], voices: [] })),
} }));
const config = { configId: '', transcriptionModel: 'whisper-1', speechModel: 'tts-1', voice: 'alloy', canEdit: true,
  connections: [{ id: 'speech-connection', name: '语音专用连接', baseUrl: 'https://speech.example' }] };
describe('语音配置和原口播证据', () => {
  beforeEach(() => { request.mockReset(); request.mockResolvedValue(config); });
  it('修改配置后须先保存，保存成功才可提交转写', async () => {
    const analyze = vi.fn();
    render(<FissionPipelinePanel transcript={null} matches={[]} busy={false} disabled={false} onAnalyze={analyze} />);
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    fireEvent.click(screen.getByText('语音模型配置'));
    fireEvent.change(screen.getByLabelText('接口连接'), { target: { value: 'speech-connection' } });
    expect(screen.getByTestId('content.audio.analyze')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '保存语音配置' }));
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    expect(request).toHaveBeenLastCalledWith('PUT', expect.objectContaining({ configId: 'speech-connection' }));
    fireEvent.click(screen.getByTestId('content.audio.analyze')); expect(analyze).toHaveBeenCalledOnce();
  });
  it('普通用户不展示语音模型详情，但仍可看到统一拆解表', async () => {
    request.mockResolvedValue({ ...config, canEdit: false });
    render(<FissionPipelinePanel transcript={{ model: 'whisper-1', segments: [{ start: 0, end: 2.5, text: '原口播内容' }] }}
      matches={[{ sourceStartSeconds: 0, sourceEndSeconds: 2.5, sellingPoint: '商品颜色', visual: '商品特写' }]} busy={false} disabled={false} onAnalyze={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('转写与配音配置已由平台统一管理，可直接使用。')).toBeInTheDocument());
    expect(screen.queryByText('语音模型配置')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('转写模型')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '测试转写与配音试听（可能计费）' })).not.toBeInTheDocument();
    expect(screen.getByTestId('content.transcript')).toHaveTextContent('00:00.0 - 00:02.5');
    expect(screen.getByTestId('content.shot.matches')).toHaveTextContent('商品颜色');
    expect(screen.queryByText(/语音转写与画面采样/)).not.toBeInTheDocument();
  });
  it('配置获取失败时阻止提交，不默默使用不明服务', async () => {
    request.mockRejectedValue(new Error('配置加载失败'));
    render(<FissionPipelinePanel transcript={null} matches={[]} busy={false} disabled={false} onAnalyze={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('配置加载失败'));
    expect(screen.getByTestId('content.audio.analyze')).toBeDisabled();
  });
  it('转写核查面板独占统一结果区，不再另列镜头表或重复转写', async () => {
    render(<FissionPipelinePanel transcript={{ model: 'asr', segments: [{ start: 0, end: 2, text: '原文' }] }}
      reviewPanel={<section data-testid="review-panel">核查口播</section>}
      matches={[{ sourceStartSeconds: 0, sourceEndSeconds: 2, sellingPoint: '商品卖点' }]} busy={false} disabled={false} onAnalyze={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    const results = screen.getByTestId('content.audio.results');
    expect(results).toHaveClass('is-single', 'is-unified');
    expect(results.children[0]).toBe(screen.getByTestId('review-panel'));
    expect(results.children).toHaveLength(1);
    expect(screen.queryByTestId('content.shot.matches')).not.toBeInTheDocument();
    expect(screen.queryByTestId('content.transcript')).not.toBeInTheDocument();
  });
  it('只有转写核查时使用单栏，不预留空白列', async () => {
    render(<FissionPipelinePanel transcript={null} reviewPanel={<section>核查口播</section>} matches={[]} busy={false} disabled={false} onAnalyze={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('content.audio.analyze')).toBeEnabled());
    expect(screen.getByTestId('content.audio.results')).toHaveClass('is-single');
    expect(screen.getByTestId('content.audio.results').children).toHaveLength(1);
  });
});
