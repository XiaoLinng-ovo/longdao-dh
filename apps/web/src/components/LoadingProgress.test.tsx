import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoadingProgress } from './LoadingProgress';
import { ActionProgressOverlay } from './ActionProgressOverlay';
import { PlatformStateProvider, usePlatformState } from '../app/usePlatformState';
import { taskProgress } from './task-progress';

afterEach(() => vi.useRealTimers());

function Controls() {
  const store = usePlatformState();
  return <><button onClick={() => store.startAction('测试任务')}>start</button>
    <button onClick={() => store.updateAction(25, '已完成 1/4 项')}>update</button>
    <button onClick={store.finishAction}>finish</button>
    <ActionProgressOverlay open={Boolean(store.actionProgress)} title={store.actionProgress?.title ?? ''} progress={store.actionProgress?.progress ?? null} />
  </>;
}

describe('真实加载进度', () => {
  it('时间流逝不产生百分比，仅真实回调更新数值', () => {
    vi.useFakeTimers();
    render(<PlatformStateProvider><Controls /></PlatformStateProvider>);
    fireEvent.click(screen.getByText('start'));
    act(() => vi.advanceTimersByTime(60000));
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(screen.queryByText(/\d+%/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('update'));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    act(() => vi.advanceTimersByTime(60000));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    fireEvent.click(screen.getByText('finish'));
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('start'));
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('小手机跟随真实端点，未知进度不伪造位置', () => {
    const view = render(<LoadingProgress value={40} label="测试进度" active />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(document.querySelector('.loading-progress')).toHaveStyle('--loading-progress: 40%');
    expect(document.querySelector('.loading-phone')).not.toBeNull();
    expect(document.querySelector('.loading-phone-speaker')).not.toBeNull();
    expect(document.querySelector('.loading-runner-sprite')).toBeNull();
    view.rerender(<LoadingProgress value={null} label="测试进度" active />);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(document.querySelector('.loading-progress')).toHaveAttribute('data-indeterminate', 'true');
    expect(screen.getByText('进度待返回')).toBeInTheDocument();
    expect(screen.queryByText('40%')).not.toBeInTheDocument();
    view.rerender(<LoadingProgress value={100} label="测试进度" />);
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(document.querySelector('.loading-progress')).toHaveAttribute('data-active', 'false');
    expect(document.querySelector('.loading-progress')).toHaveStyle('--loading-progress: 100%');
    expect(document.querySelector('.loading-runner')).not.toBeNull();
  });

  it('拒绝旧的固定阶段百分比与无效计数', () => {
    expect(taskProgress({status:'running'}).value).toBeNull();
    expect(taskProgress({status:'running',progressInfo:{kind:'units',stage:'镜头',completed:1,total:4}}).value).toBe(25);
    expect(taskProgress({status:'running',progressInfo:{kind:'units',stage:'镜头',completed:1,total:0}}).value).toBeNull();
    expect(taskProgress({status:'running',progressInfo:{kind:'units',stage:'镜头',completed:Infinity,total:4}}).value).toBeNull();
    expect(taskProgress({status:'succeeded'}).value).toBe(100);
    expect(taskProgress({status:'failed',progressInfo:{kind:'units',stage:'镜头',completed:4,total:4}}).value).toBeNull();
    expect(taskProgress({status:'running',progressInfo:{kind:'units',stage:'镜头',completed:1,total:4,currentPercent:60}}).value).toBe(40);
    expect(taskProgress({status:'queued'}).value).toBe(0);
  });
});

