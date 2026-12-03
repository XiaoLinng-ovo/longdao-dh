import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FissionStageActivity, type FissionStage } from './FissionStageActivity';

describe('模块内任务进度', () => {
  it('shows duration review distinctly without a spinner or success label',()=>{
    render(<FissionStageActivity stage="generate" state={{tasks:[{id:'review',status:'failed',progress:40,errorCode:'ORIGINAL_NATIVE_DURATION_REVIEW_REQUIRED',error:'原镜头已保留，时长超出自动适配范围'}]}}/>);
    expect(screen.getByRole('status')).toHaveTextContent('时长待核对，已有生成记录已保留');
    expect(screen.getByRole('alert')).toHaveTextContent('原镜头已保留');
    expect(document.querySelector('.stage-spinner')).toBeNull();
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
  });
  it.each<FissionStage>(['analysis', 'transcript', 'storyboard', 'generate'])('%s 显示真实执行进度并实时更新', stage => {
    const view = render(<FissionStageActivity stage={stage} state={{tasks:[{id:'task',status:'running',progress:30,progressInfo:{kind:'units',stage:'镜头',completed:3,total:10}}]}} />);
    const activity = screen.getByTestId('content.stage.'+stage);
    expect(activity).toHaveAttribute('data-state','running');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','30');
    expect(screen.getByRole('status')).toHaveTextContent('30%');
    expect(activity.querySelector('.loading-runner')).not.toBeNull();
    view.rerender(<FissionStageActivity stage={stage} state={{tasks:[{id:'task',status:'running',progress:68,progressInfo:{kind:'units',stage:'镜头',completed:68,total:100}}]}} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','68');
  });

  it('排队保留等待动画但不伪造进度，暂停后停止动画', () => {
    const state={tasks:[{id:'task',status:'queued',progress:30}]};
    const view=render(<FissionStageActivity stage="transcript" state={state} />);
    expect(screen.getByRole('status')).toHaveTextContent('已排队，等待处理');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','0');
    expect(document.querySelector('.loading-runner')).not.toBeNull();
    expect(screen.getByRole('status')).not.toHaveTextContent('30%');
    view.rerender(<FissionStageActivity stage="transcript" state={{...state,paused:true}} />);
    expect(screen.getByRole('status')).toHaveTextContent('已暂停，等待恢复派发');
    expect(document.querySelector('.loading-runner')).toBeNull();
  });

  it('多版本生成汇总进度，并保留失败版本的原因', () => {
    render(<FissionStageActivity stage="generate" state={{tasks:[
      {id:'one',variant:1,status:'succeeded',progress:100},
      {id:'two',variant:2,status:'running',progress:50},
      {id:'three',variant:3,status:'failed',progress:0,error:'视频接口暂时不可用'},
    ]}} />);
    expect(screen.getByRole('status')).toHaveTextContent('已完成 1/3 版');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','33');
    expect(screen.getByText('第 3 版：视频接口暂时不可用')).toBeInTheDocument();
  });

  it('未成功不显示100%，成功后停止动画', () => {
    const view=render(<FissionStageActivity stage="analysis" state={{tasks:[{id:'one',status:'running',progress:100}]}} />);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    view.rerender(<FissionStageActivity stage="analysis" state={{tasks:[{id:'one',status:'succeeded',progress:100}]}} loading />);
    expect(screen.getByRole('status')).toHaveTextContent('原视频画面分析已完成');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','100');
    expect(document.querySelector('.stage-spinner')).toBeNull();
  });

  it('重新提交时不沿用上次成功的100%',()=>{
    render(<FissionStageActivity stage="storyboard" loading submitting state={{tasks:[{id:'old',status:'succeeded',progress:100}]}} />);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(screen.getByRole('status')).toHaveTextContent('正在提交');
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
  });
  it('没有任务不显示虚假进度，提交时只显示加载状态', () => {
    const view=render(<FissionStageActivity stage="storyboard" />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    view.rerender(<FissionStageActivity stage="storyboard" loading />);
    expect(screen.getByRole('status')).toHaveTextContent('正在提交AI 分镜生成');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
  });

  it('失败保留真实节点百分比、失败原因和错误编号，停止动画', () => {
    render(<FissionStageActivity stage="storyboard" displayName="新脚本创作" state={{tasks:[{
      id:'failed',status:'failed',progress:0,progressInfo:{kind:'units',stage:'已校验 1/2 版新脚本',completed:1,total:3,unit:'步'},
      error:'第二版模型调用失败',errorCode:'AI_PROVIDER_UNAVAILABLE',
    }]}} />);
    expect(screen.getByRole('status')).toHaveTextContent('新脚本创作失败33%');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','33');
    expect(screen.getByRole('alert')).toHaveTextContent('第二版模型调用失败');
    expect(screen.getByRole('alert')).toHaveTextContent('AI_PROVIDER_UNAVAILABLE');
    expect(document.querySelector('.loading-progress')).toHaveAttribute('data-active','false');
  });

  it('多版本包含供应商真实进度，而不是只统计已成功版本', () => {
    render(<FissionStageActivity stage="generate" state={{tasks:[
      {id:'one',status:'succeeded',progress:100},
      {id:'two',status:'running',progress:0,progressInfo:{kind:'units',stage:'镜头生成',completed:1,total:4,currentPercent:60}},
    ]}} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','70');
  });

  it('状态同步中断只保留最后读数，不再显示活动动画', () => {
    render(<FissionStageActivity stage="transcript" stale state={{tasks:[
      {id:'one',status:'running',progress:60,progressInfo:{kind:'units',stage:'等待参考视频理解结果',completed:3,total:5,unit:'步'}},
    ]}} />);
    expect(screen.getByRole('status')).toHaveTextContent('状态待同步');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','60');
    expect(document.querySelector('.stage-spinner')).toBeNull();
    expect(document.querySelector('.loading-progress')).toHaveAttribute('data-active','false');
  });

  it('可降级的参考分析不显示为生成失败或泄露内部错误', () => {
    render(<FissionStageActivity stage="transcript" state={{tasks:[{
      id:'reference',status:'degraded',progress:60,error:'private diagnostic',errorCode:'SHOT_MATCH_INVALID',
      referenceAnalysis:{status:'unavailable',basis:'product-only',warnings:['REFERENCE_OUTPUT_UNAVAILABLE']},
    }]}} />);
    expect(screen.getByRole('status')).toHaveTextContent('参考资料不足，已按商品资料继续创作');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('private diagnostic')).not.toBeInTheDocument();
    expect(document.querySelector('.stage-spinner')).toBeNull();
  });
  it('已回传镜头的本地处理异常不再声称视频未生成',()=>{
    render(<FissionStageActivity stage="generate" state={{tasks:[{id:'local',status:'failed',progress:20,progressInfo:{kind:'units',stage:'校验视频',completed:1,total:5,unit:'步'},errorCode:'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT',error:'严格定长与完整原声冲突'}]}}/>);
    expect(screen.getByRole('status')).toHaveTextContent('镜头已生成，后期处理待完成');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','20');
    expect(screen.getByRole('alert')).toHaveTextContent('严格定长与完整原声冲突');
    expect(screen.queryByText('处理中')).not.toBeInTheDocument();
  });

  it('依赖失败导致取消也立即显示原因，不伪装为排队', () => {
    render(<FissionStageActivity stage="storyboard" state={{tasks:[
      {id:'board',status:'cancelled',progress:0,errorCode:'REFERENCE_DEPENDENCY_FAILED',error:'参考理解失败，脚本未执行'},
    ]}} />);
    expect(screen.getByTestId('content.stage.storyboard')).toHaveAttribute('data-state','blocked');
    expect(screen.getByRole('status')).toHaveTextContent('未执行');
    expect(screen.getByText('参考理解失败，脚本未执行')).toBeInTheDocument();
  });
});
