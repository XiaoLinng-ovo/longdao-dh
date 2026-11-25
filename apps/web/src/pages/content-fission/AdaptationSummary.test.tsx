import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AdaptationSummary as Summary } from '../../services/fission-batch-api';
import { AdaptationSummary } from './AdaptationSummary';

const summary: Summary = { version: 1, status: 'pending',
  coverage: { mode: 'partial-audio', omittedSegments: 3, description: '存疑口播已排除，不补写缺失内容。' },
  methods: [{ key: 'hookPattern', label: '开头结构', available: true }, { key: 'pacing', label: '叙事节奏', available: false }],
  replacements: [{ label: '事实', description: '原片卖点不作为本次事实依据。' }],
};
describe('改编依据', () => {
  it('默认折叠，只展示安全摘要，展开和收起不触发任何 API', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const review = vi.fn();
    const view = render(<AdaptationSummary summary={summary} needsReview={false} stale={false} onReviewFacts={review}/>);
    const details = view.container.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(screen.getByText('等待新脚本')).toBeInTheDocument();
    fireEvent.click(screen.getByText('改编依据'));
    expect(details.open).toBe(true);
    expect(screen.getByText('已提取抽象方法')).toBeVisible();
    expect(screen.getByText('暂无可验证记录')).toBeVisible();
    expect(screen.getByText('已排除存疑口播：3 段')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '核对主体资料' }));
    expect(review).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('改编依据'));
    expect(details.open).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
  it('历史无摘要时不解析或展示原始分析作替代', () => {
    const view = render(<AdaptationSummary needsReview={false} stale={false} onReviewFacts={vi.fn()}/>);
    expect(view.container).toBeEmptyDOMElement();
  });
  it('逐版展示已核对的事实和取舍，未知参考时长不补造', () => {
    const view = render(<AdaptationSummary summary={{ ...summary, variants: [
      { index: 1, sourceDurationSeconds: 38, targetDurationSeconds: 5, coreFacts: ['容量500ml'],
        retainedMethods: [{ key: 'demonstration', label: '展示方法' }], omittedMethods: [{ key: 'conversion', label: '收尾引导', reason: '目标时长有限' }] },
      { index: 2, sourceDurationSeconds: null, targetDurationSeconds: 10, coreFacts: ['白色杯身'], retainedMethods: [], omittedMethods: [] },
    ] }} needsReview={false} stale={false} onReviewFacts={vi.fn()}/>);
    expect(view.container.querySelector('details')!.open).toBe(false);
    fireEvent.click(screen.getByText('改编依据'));
    expect(screen.getByText('第 1 版 · 38 秒参考 → 5 秒成片')).toBeVisible();
    expect(screen.getByText('第 2 版 · 参考时长未知 → 10 秒成片')).toBeVisible();
    expect(screen.getByText('容量500ml')).toBeVisible();
    expect(screen.getByText('收尾引导：目标时长有限')).toBeVisible();
    expect(screen.queryByText('镜头生成计划')).not.toBeInTheDocument();
  });
  it('未保存或待同步时不将旧摘要显示为已确认', () => {
    const p = { summary: { ...summary, status: 'current' as const }, needsReview: false, stale: false, onReviewFacts: vi.fn() };
    const view = render(<AdaptationSummary {...p}/>);
    expect(screen.getByText('本次分镜已确认')).toBeInTheDocument();
    view.rerender(<AdaptationSummary {...p} needsReview/>);
    expect(screen.queryByText('本次分镜已确认')).not.toBeInTheDocument();
    expect(screen.getByText('分镜待确认或资料已变化')).toBeInTheDocument();
    view.rerender(<AdaptationSummary {...p} stale/>);
    expect(screen.getByText('状态待同步')).toBeInTheDocument();
  });
});
