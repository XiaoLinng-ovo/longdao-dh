import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FissionStageActivity, type FissionStage } from './FissionStageActivity';

describe('模块内任务进度', () => {
  it.each<FissionStage>(['analysis', 'transcript', 'storyboard', 'generate'])('%s 显示真实执行进度并实时更新', stage => {
    const view = render(<FissionStageActivity stage={stage} state={{tasks:[{id:'task',status:'running',progress:30}]}} />);
    const activity = screen.getByTestId('content.stage.'+stage);
    expect(activity).toHaveAttribute('data-state','running');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','30');
    expect(screen.getByRole('status')).toHaveTextContent('30%');
    expect(activity.querySelector('.fission-stage-progress i')).not.toBeNull();
    view.rerender(<FissionStageActivity stage={stage} state={{tasks:[{id:'task',status:'running',progress:68}]}} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','68');
  });

  it('排队和暂停不冒充正在执行，也不播放手机动画', () => {
    const state={tasks:[{id:'task',status:'queued',progress:30}]};
    const view=render(<FissionStageActivity stage="transcript" state={state} />);
    expect(screen.getByRole('status')).toHaveTextContent('已排队，等待处理');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','0');
    expect(document.querySelector('.fission-stage-progress i')).toBeNull();
    view.rerender(<FissionStageActivity stage="transcript" state={{...state,paused:true}} />);
    expect(screen.getByRole('status')).toHaveTextContent('已暂停，等待恢复派发');
  });

  it('多版本生成汇总进度，并保留失败版本的原因', () => {
    render(<FissionStageActivity stage="generate" state={{tasks:[
      {id:'one',variant:1,status:'succeeded',progress:100},
      {id:'two',variant:2,status:'running',progress:50},
      {id:'three',variant:3,status:'failed',progress:0,error:'视频接口暂时不可用'},
    ]}} />);
    expect(screen.getByRole('status')).toHaveTextContent('已完成 1/3 版');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','50');
    expect(screen.getByText('第 3 版：视频接口暂时不可用')).toBeInTheDocument();
  });

  it('未成功不显示100%，成功后停止动画', () => {
    const view=render(<FissionStageActivity stage="analysis" state={{tasks:[{id:'one',status:'running',progress:100}]}} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','99');
    view.rerender(<FissionStageActivity stage="analysis" state={{tasks:[{id:'one',status:'succeeded',progress:100}]}} loading />);
    expect(screen.getByRole('status')).toHaveTextContent('原视频画面分析已完成');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','100');
    expect(document.querySelector('.stage-spinner')).toBeNull();
  });

  it('没有任务不显示虚假进度，提交时只显示加载状态', () => {
    const view=render(<FissionStageActivity stage="storyboard" />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    view.rerender(<FissionStageActivity stage="storyboard" loading />);
    expect(screen.getByRole('status')).toHaveTextContent('正在提交AI 分镜生成');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });
});
