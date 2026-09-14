import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AdflowPage } from './AdflowPage';
import { defaultPersistedWorkflow, type PersistedWorkflow } from '../../app/types';

const baseState: PersistedWorkflow = {
  ...defaultPersistedWorkflow,
  selectedProductIds: ['p1'],
  selectedVideoIds: ['v1'],
  currentStep: 'video',
  approved: true,
  count: 5,
  campaigns: [],
};

describe('AdflowPage', () => {
  it('validates daily budget and target ROI before saving a draft', () => {
    const notify = vi.fn();
    const patch = vi.fn();
    render(<AdflowPage state={baseState} patch={patch} notify={notify} />);

    fireEvent.change(screen.getByTestId('campaign.budget'), { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(notify).toHaveBeenCalledWith('日预算不能低于 100 元');
    expect(patch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('campaign.budget'), { target: { value: '1000' } });
    fireEvent.change(screen.getByTestId('campaign.roi'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(notify).toHaveBeenCalledWith('目标 ROI 必须大于 0');
    expect(patch).not.toHaveBeenCalled();
  });

  it('saves a campaign draft and lets the operator launch, pause, and resume it', () => {
    const notify = vi.fn();
    function Harness() {
      const [state, setState] = useState(baseState);
      return <AdflowPage
        state={state}
        patch={(next) => setState((current) => ({ ...current, ...next }))}
        notify={notify}
      />;
    }

    render(<Harness />);
    fireEvent.change(screen.getByTestId('campaign.budget'), { target: { value: '12000' } });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));

    expect(screen.getByText('花知晓小雏菊腮红 · 智能增长计划')).toBeInTheDocument();
    expect(screen.getByText('草稿')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('campaign.stoploss.campaign-p1'));
    fireEvent.click(screen.getByTestId('campaign.launch'));
    expect(screen.getByText('投放中')).toBeInTheDocument();
    expect(screen.getByText('¥2,160')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('campaign.pause'));
    expect(screen.getByText('已暂停')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('campaign.pause'));
    expect(screen.getByText('投放中')).toBeInTheDocument();
  });

  it('backfills a saved draft into the editing form', () => {
    const notify = vi.fn();
    function Harness() {
      const [state, setState] = useState<PersistedWorkflow>({ ...baseState, campaigns: [{
        id: 'campaign-p1', name: '花知晓小雏菊腮红 · 智能增长计划', video: '黄皮腮红怎么选？这块真的显白', budget: 9999, spend: 0, views: 0, conversion: 0, roi: 0, status: '草稿' as const, stopLoss: false, autoScale: true, productId: 'p1', videoId: 'v1', targetRoi: 3.3, startDate: '2026-09-20', endDate: '2026-09-27',
      }]});
      return <AdflowPage state={state} patch={(next) => setState((current) => ({ ...current, ...next }))} notify={notify} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByTestId('campaign.edit'));
    expect(screen.getByDisplayValue('9999')).toBeInTheDocument();
    expect(screen.getByDisplayValue('3.3')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2026-09-20')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2026-09-27')).toBeInTheDocument();
    expect(notify).toHaveBeenCalledWith('草稿已回填到编辑区');
  });

  it('guards product and video consistency before saving', () => {
    const notify = vi.fn();
    const patch = vi.fn();
    render(<AdflowPage state={{ ...baseState, selectedVideoIds: ['v1', 'v3'] }} patch={patch} notify={notify} />);
    fireEvent.change(screen.getByTestId('campaign.video'), { target: { value: 'v3' } });
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    expect(notify).toHaveBeenCalledWith('视频素材必须与投放商品一致');
    expect(patch).not.toHaveBeenCalled();
  });

  it('toggles stop-loss and auto-scale rules and reflects them in the campaign row', () => {
    const notify = vi.fn();
    function Harness() {
      const [state, setState] = useState(baseState);
      return <AdflowPage state={state} patch={(next) => setState((current) => ({ ...current, ...next }))} notify={notify} />;
    }
    render(<Harness />);

    fireEvent.click(screen.getByTestId('campaign.rule.stoploss'));
    expect(screen.getByTestId('campaign.rule.stoploss')).toHaveTextContent('已关闭');
    fireEvent.click(screen.getByTestId('campaign.rule.autoscale'));
    expect(screen.getByTestId('campaign.rule.autoscale')).toHaveTextContent('已开启');
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));

    expect(screen.getByTestId('campaign.stoploss.campaign-p1')).toHaveTextContent('止损关');
    expect(screen.getByTestId('campaign.autoscale.campaign-p1')).toHaveTextContent('放量开');
  });

  it('auto-stops a campaign when stop-loss is on and ROI falls below threshold', () => {
    const notify = vi.fn();
    function Harness() {
      const [state, setState] = useState(baseState);
      return <AdflowPage state={state} patch={(next) => setState((current) => ({ ...current, ...next }))} notify={notify} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    fireEvent.click(screen.getByTestId('campaign.launch'));
    expect(screen.getByText('ROI异常')).toBeInTheDocument();
    expect(screen.getByText('0.62')).toBeInTheDocument();
    expect(notify).toHaveBeenCalledWith('ROI 低于阈值，计划已自动止损暂停');
    fireEvent.click(screen.getByTestId('campaign.pause'));
    expect(screen.getByText('投放中')).toBeInTheDocument();
  });

  it('shows audience insights and recalculates budget allocation from the editable budget', () => {
    const notify = vi.fn();
    render(<AdflowPage state={baseState} patch={vi.fn()} notify={notify} />);

    expect(screen.getByText('AI 人群画像分析')).toBeInTheDocument();
    expect(screen.getByText('美妆护肤')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('campaign.budget'), { target: { value: '10000' } });
    expect(screen.getByText('¥3,600 (36%)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存预算方案' }));
    expect(notify).toHaveBeenCalledWith('预算分配已保存');
  });
});
