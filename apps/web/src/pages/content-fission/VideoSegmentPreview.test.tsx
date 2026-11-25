import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoSegmentPreview } from './VideoSegmentPreview';

const { request }=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../../services/fission-pipeline-api',()=>({originalFissionApi:{request}}));
const plan = {
  targetDurationSeconds:30,model:'seedance-2.0',mode:'segmented',transitionMode:'cut',
  allowedShotDurations:[4,5,6,7,8,9,10,11,12],
  frameConstraints:{firstLastFrames:false,status:'unverified',reason:'Not verified'},
  segments:[{index:1,startSeconds:0,endSeconds:8,durationSeconds:8},
    {index:2,startSeconds:8,endSeconds:16,durationSeconds:8},
    {index:3,startSeconds:16,endSeconds:23,durationSeconds:7},
    {index:4,startSeconds:23,endSeconds:30,durationSeconds:7}],
};
describe('分段预案',()=>{
  beforeEach(()=>{request.mockReset();});
  afterEach(cleanup);
  it('只读取时长预案，展示时段和未验证的首尾帧能力',async()=>{
    request.mockResolvedValue(plan);
    render(<VideoSegmentPreview durationSeconds={30}/>);
    expect(screen.getByLabelText('分段预案')).toHaveAttribute('aria-busy','true');
    expect(await screen.findByText(/30 秒 · 4 段/)).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText('23–30 秒')).toBeVisible();
    expect(screen.getByText(/首尾帧：接口能力未确认/)).toBeVisible();
    expect(request).toHaveBeenCalledExactlyOnceWith('fission-pipeline/video-plan','POST',{durationSeconds:30,transitionMode:'cut'},expect.any(AbortSignal));
  });
  it('模型限制错误可重试，不提交生成任务',async()=>{
    request.mockRejectedValueOnce(new Error('模型无法精确组合15秒')).mockResolvedValueOnce(plan);
    render(<VideoSegmentPreview durationSeconds={15} modelOverride="sora-2"/>);
    expect(await screen.findByText(/无法精确组合15秒/)).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'重新读取分段预案'}));
    expect(await screen.findByText(/30 秒 · 4 段/)).toBeVisible();
    expect(request).toHaveBeenCalledTimes(2);
    for(const call of request.mock.calls) expect(call.slice(0,3)).toEqual(['fission-pipeline/video-plan','POST',{durationSeconds:15,model:'sora-2',transitionMode:'cut'}]);
  });
  it('切换时长中止旧预览，并忽略晚到的结果',async()=>{
    let finishOld:((value:unknown)=>void)|undefined;
    request.mockImplementationOnce(()=>new Promise(resolve=>{finishOld=resolve;})).mockResolvedValueOnce(plan);
    const {rerender,unmount}=render(<VideoSegmentPreview durationSeconds={15}/>);
    await waitFor(()=>expect(request).toHaveBeenCalledOnce());
    const oldSignal=request.mock.calls[0][3] as AbortSignal;
    rerender(<VideoSegmentPreview durationSeconds={30}/>);
    expect(oldSignal.aborted).toBe(true);
    expect(await screen.findByText(/30 秒 · 4 段/)).toBeVisible();
    finishOld?.({...plan,targetDurationSeconds:15,segments:plan.segments.slice(0,2)});
    await waitFor(()=>expect(screen.queryByText(/15 秒 · 2 段/)).not.toBeInTheDocument());
    const newSignal=request.mock.calls[1][3] as AbortSignal;
    unmount();
    expect(newSignal.aborted).toBe(true);
  });
  it('独立展示尾帧参考接续，切回普通切镜会重新预览',async()=>{
    request.mockResolvedValueOnce({...plan,transitionMode:'tail-reference'}).mockResolvedValueOnce(plan);
    const {rerender}=render(<VideoSegmentPreview durationSeconds={30} transitionMode="tail-reference"/>);
    expect(await screen.findByText(/尾帧参考接续 · 效果待真实样片验证/)).toBeVisible();
    expect(request.mock.calls[0][2]).toEqual({durationSeconds:30,transitionMode:'tail-reference'});
    rerender(<VideoSegmentPreview durationSeconds={30} transitionMode="cut"/>);
    expect(await screen.findByText(/衔接：普通切镜/)).toBeVisible();
    expect(request.mock.calls[1][2]).toEqual({durationSeconds:30,transitionMode:'cut'});
  });
});
