import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptReviewPanel } from './TranscriptReviewPanel';
import type { TranscriptReview } from '../../services/fission-pipeline-api';
const transcript = vi.hoisted(() => vi.fn());
const proofread = vi.hoisted(() => vi.fn());
vi.mock('../../services/fission-pipeline-api', () => ({ fissionPipelineApi: { transcript, proofread } }));
const review: TranscriptReview = {
  analysisVersionId: 'version-1', revision: null, confirmed: false, reviewRequired: true, canEdit: true, duration: 10, transcriptSource: 'asr',
  transcript: { model: 'asr', segments: [{ start: 0, end: 2, text: '识别错误' }] },
  asrTranscript: { model: 'asr', segments: [{ start: 0, end: 2, text: '识别错误' }] },
};
describe('语音转文字人工核查', () => {
  it('同一行展示原片分析、画面和转录，直接编辑对应口播', () => {
    render(<TranscriptReviewPanel taskId='task-1' review={review} matches={[{ sourceStartSeconds: 0, sourceEndSeconds: 2, visual: '包装特写', sellingPoint: '包装颜色', analysis: '实物细节吸引注意' }]} busy={false} onConfirmed={vi.fn()} onDirtyChange={vi.fn()} />);
    const row = screen.getByText('识别错误').closest('tr');
    expect(row).toHaveTextContent('实物细节吸引注意');
    expect(row).toHaveTextContent('包装特写');
    fireEvent.click(screen.getByRole('button', { name: '编辑修改' }));
    fireEvent.change(screen.getByLabelText('核查文字 1'), { target: { value: '人工确认的口播' } });
    expect(screen.getByLabelText('核查文字 1').closest('tr')).toHaveTextContent('包装特写');
    expect(screen.getByLabelText('核查文字 1')).toHaveValue('人工确认的口播');
  });
  beforeEach(() => { transcript.mockReset(); proofread.mockReset(); });
  it('只展示语音转写并将修改后的文字和版本一同提交', async () => {
    const confirmed = { ...review, confirmed: true, revision: 'review-1' };
    transcript.mockResolvedValue(confirmed); const onConfirmed = vi.fn(), onDirtyChange = vi.fn();
    render(<TranscriptReviewPanel taskId='task-1' review={review} busy={false} onConfirmed={onConfirmed} onDirtyChange={onDirtyChange} />);
    expect(screen.getByRole('region', { name: '语音转文字核查' })).toBeInTheDocument();
    expect(screen.getByTestId('content.transcript.review')).toHaveTextContent('识别错误');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText('采用语音草稿')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '编辑修改' }));
    expect(screen.getByLabelText('核查文字 1')).toHaveValue('识别错误');
    expect(screen.queryByText(/字幕证据|差异分段|采用.*字幕/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('核查文字 1'), { target: { value: '保温杯五百毫升' } });
    expect(screen.getByLabelText('核查文字 1')).toHaveValue('保温杯五百毫升');
    fireEvent.click(screen.getByRole('button', { name: '确认文字并保存' }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(confirmed));
    expect(transcript).toHaveBeenCalledWith('task-1', { analysisVersionId: 'version-1', expectedRevision: null, segments: [{ start: 0, end: 2, text: '保温杯五百毫升' }] });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  it('清空或越界时间戳不能保存；恢复原值后取消未保存状态', () => {
    const onDirtyChange = vi.fn();
    render(<TranscriptReviewPanel taskId='task-1' review={review} busy={false} onConfirmed={vi.fn()} onDirtyChange={onDirtyChange} />);
    fireEvent.click(screen.getByRole('button', { name: '编辑修改' }));
    fireEvent.change(screen.getByLabelText('结束（秒） 1'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: '确认文字并保存' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('结束（秒） 1'), { target: { value: '11' } });
    expect(screen.getByRole('button', { name: '确认文字并保存' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('结束（秒） 1'), { target: { value: '2' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: '确认文字并保存' })).toBeEnabled();
  });
  it('只读用户不能修改，保存冲突时不伪装为成功', async () => {
    const rendered = render(<TranscriptReviewPanel taskId='task-1' review={{ ...review, canEdit: false }} busy={false} onConfirmed={vi.fn()} onDirtyChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: '编辑修改' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '确认文字并保存' })).toBeDisabled();
    rendered.unmount();
    transcript.mockRejectedValue(new Error('分析或核查结果已更新，请刷新后重新核查')); const confirmed = vi.fn();
    render(<TranscriptReviewPanel taskId='task-1' review={review} busy={false} onConfirmed={confirmed} onDirtyChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '编辑修改' }));
    fireEvent.change(screen.getByLabelText('核查文字 1'), { target: { value: '保留我的修改' } });
    fireEvent.click(screen.getByRole('button', { name: '确认文字并保存' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('已更新'));
    expect(confirmed).not.toHaveBeenCalled();
    expect(screen.getByLabelText('核查文字 1')).toHaveValue('保留我的修改');
  });
  it('取消统一编辑会恢复原文并解除下游未保存状态', () => {
    const onDirtyChange = vi.fn();
    render(<TranscriptReviewPanel taskId='task-1' review={review} busy={false} onConfirmed={vi.fn()} onDirtyChange={onDirtyChange} />);
    fireEvent.click(screen.getByRole('button', { name: '编辑修改' }));
    fireEvent.change(screen.getByLabelText('核查文字 1'), { target: { value: '尚未保存' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: '取消修改' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('content.transcript.review')).toHaveTextContent('识别错误');
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(transcript).not.toHaveBeenCalled();
  });
  it('运行任务时不能进入编辑或确认', () => {
    render(<TranscriptReviewPanel taskId='task-1' review={review} busy onConfirmed={vi.fn()} onDirtyChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: '编辑修改' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '确认文字并保存' })).toBeDisabled();
  });
  it('默认收起原视频，点击时间条可以定位原片', () => {
    render(<TranscriptReviewPanel taskId='task-1' review={review} sourceUrl='/source.mp4' busy={false} onConfirmed={vi.fn()} onDirtyChange={vi.fn()} />);
    const video = screen.getByLabelText('核查参考原视频') as HTMLVideoElement;
    expect(video.closest('details')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByRole('button', { name: '定位原片 1' }));
    expect(video.closest('details')).toHaveAttribute('open');
    expect(video.currentTime).toBe(0);
  });
  it('已有转写可以核查，展示修改记录但仍需人工确认，并携带核查版本保存', async () => {
    const checked: TranscriptReview = { ...review, proofreadRevision: 'check-1', transcriptSource: 'proofread',
      transcript: { model: 'fixture', segments: [{ start: 0, end: 2, text: '尔木萄粉扑' }] }, proofread: {
        skill: 'transcript-proofread-v1', checkedAt: '2026-10-23T00:00:00Z', status: 'completed', model: 'fixture',
        corrections: [{ index: 0, original: '耳木桃粉扑', corrected: '尔木萄粉扑', reason: '品牌名纠错', basis: 'glossary' }],
        issues: [], references: { status: 'not-configured', items: [] },
      } };
    proofread.mockResolvedValue(checked); transcript.mockResolvedValue({ ...checked, confirmed: true });
    const onConfirmed = vi.fn();
    render(<TranscriptReviewPanel taskId='task-1' review={review} busy={false} onConfirmed={onConfirmed} onDirtyChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'AI 核查' }));
    await waitFor(() => expect(screen.getByTestId('content.transcript.review')).toHaveTextContent('尔木萄粉扑'));
    expect(proofread).toHaveBeenCalledWith('task-1', { analysisVersionId: 'version-1', expectedProofreadRevision: null });
    expect(onConfirmed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(/AI 核查完成/));
    expect(screen.getByText('品牌名纠错')).toBeVisible();
    expect(screen.getByText('实时信息未核实')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '确认文字并保存' }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalled());
    expect(transcript).toHaveBeenCalledWith('task-1', { analysisVersionId: 'version-1', expectedRevision: null, expectedProofreadRevision: 'check-1', segments: checked.transcript.segments });
  });
  it('核查期间锁定操作，失败时保留现有转写', async () => {
    let reject!: (error: Error) => void;
    proofread.mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    render(<TranscriptReviewPanel taskId='task-1' review={review} busy={false} onConfirmed={vi.fn()} onDirtyChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'AI 核查' }));
    expect(screen.getByRole('button', { name: '核查中…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '编辑修改' })).toBeDisabled();
    reject(new Error('核查服务暂不可用'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('核查服务暂不可用'));
    expect(screen.getByTestId('content.transcript.review')).toHaveTextContent('识别错误');
    expect(screen.getByRole('button', { name: 'AI 核查' })).toBeEnabled();
  });
  it('只读、已确认和未保存编辑不允许AI覆盖', () => {
    const rendered = render(<TranscriptReviewPanel taskId='task-1' review={{ ...review, confirmed: true }} busy={false} onConfirmed={vi.fn()} onDirtyChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'AI 核查' })).toBeDisabled();
    rendered.unmount();
    const readonly = render(<TranscriptReviewPanel taskId='task-1' review={{ ...review, canEdit: false }} busy={false} onConfirmed={vi.fn()} onDirtyChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'AI 核查' })).toBeDisabled();
    readonly.unmount();
    render(<TranscriptReviewPanel taskId='task-1' review={review} busy={false} onConfirmed={vi.fn()} onDirtyChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '编辑修改' }));
    fireEvent.change(screen.getByLabelText('核查文字 1'), { target: { value: '我的修改' } });
    expect(screen.getByRole('button', { name: 'AI 核查' })).toBeDisabled();
  });
});
