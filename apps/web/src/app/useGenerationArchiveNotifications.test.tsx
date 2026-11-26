import { act,renderHook } from '@testing-library/react';
import { QueryClient,QueryClientProvider } from '@tanstack/react-query';
import { beforeEach,afterEach,describe,it,expect,vi } from 'vitest';
import type { ReactNode } from 'react';
import { useGenerationArchiveNotifications,watchGenerationArchive } from './useGenerationArchiveNotifications';
import { resourceCenterApi,type ResourceItem } from '../services/resource-center-api';
vi.mock('../services/resource-center-api',async original=>({...await original<typeof import('../services/resource-center-api')>(),resourceCenterApi:{generation:vi.fn(),activeGenerations:vi.fn()}}));
const result=(status:string,ids:string[])=>({id:'t1',status,items:ids.map(id=>({id}) as ResourceItem)});
function setup(){const cache=new QueryClient(),notify=vi.fn();const wrapper=({children}:{children:ReactNode})=><QueryClientProvider client={cache}>{children}</QueryClientProvider>;return{notify,...renderHook(({scope})=>useGenerationArchiveNotifications(scope,notify),{initialProps:{scope:'w1'},wrapper})};}
beforeEach(()=>{sessionStorage.clear();vi.resetAllMocks();vi.mocked(resourceCenterApi.activeGenerations).mockResolvedValue({items:[],hasMore:false});vi.useFakeTimers();});afterEach(()=>vi.useRealTimers());
describe('generation archive notifications',()=>{
  it('restores an observed task that completed while the page was reloading without replaying old outputs',async()=>{
    sessionStorage.setItem('generation-archive-watch-v1:w1',JSON.stringify([{id:'t1',ready:['old'],started:Date.now(),failureReported:false}]));
    vi.mocked(resourceCenterApi.generation).mockResolvedValue(result('succeeded',['old','new']));
    const {notify}=setup();await act(async()=>{});
    expect(notify).toHaveBeenCalledWith('1 条生成视频已保存到资源中心',{duration:3500});
  });
  it('restores active task watching after reload without resource placeholders',async()=>{
    vi.mocked(resourceCenterApi.activeGenerations).mockResolvedValue({items:[{id:'t1'}],hasMore:false});
    vi.mocked(resourceCenterApi.generation).mockResolvedValueOnce(result('running',[])).mockResolvedValue(result('succeeded',['fresh']));
    const {notify}=setup();await act(async()=>{});
    expect(resourceCenterApi.generation).toHaveBeenCalledWith('t1',expect.any(AbortSignal));
    await act(async()=>vi.advanceTimersByTimeAsync(3000));expect(notify).toHaveBeenCalledWith('1 条生成视频已保存到资源中心',{duration:3500});
  });
  it('does not label hidden or expired saved outputs as missing',async()=>{
    vi.mocked(resourceCenterApi.generation).mockResolvedValue({...result('succeeded',[]),savedCount:1,outputState:'saved'});
    const {notify}=setup();await act(async()=>watchGenerationArchive('t1','w1',true));
    await act(async()=>vi.advanceTimersByTimeAsync(180000));expect(notify).not.toHaveBeenCalled();
  });
  it('does not read or replay historical completed tasks without live observation',()=>{setup();expect(resourceCenterApi.generation).not.toHaveBeenCalled();});
  it('keeps an existing baseline, deduplicates events and never replays temporarily hidden output',async()=>{
    vi.mocked(resourceCenterApi.generation).mockResolvedValueOnce(result('running',['old'])).mockResolvedValueOnce(result('running',['old','new'])).mockResolvedValueOnce(result('running',[])).mockResolvedValue(result('succeeded',['old','new']));
    const {notify}=setup();await act(async()=>{watchGenerationArchive('t1','w1');watchGenerationArchive('t1','w1');});
    expect(resourceCenterApi.generation).toHaveBeenCalledTimes(1);expect(notify).not.toHaveBeenCalled();
    await act(async()=>{await vi.advanceTimersByTimeAsync(12000);});expect(notify).toHaveBeenCalledTimes(1);expect(notify).toHaveBeenCalledWith('1 条生成视频已保存到资源中心',{duration:3500});
  });
  it('reports a newly submitted task even when it finishes before the first poll',async()=>{
    vi.mocked(resourceCenterApi.generation).mockResolvedValue(result('succeeded',['one','two']));const {notify}=setup();
    await act(async()=>watchGenerationArchive('t1','w1',true));expect(notify).toHaveBeenCalledWith('2 条生成视频已保存到资源中心',{duration:3500});
  });
  it('aborts scope changes and discards delayed old-workspace replies',async()=>{
    let resolve!:(value:ReturnType<typeof result>)=>void;vi.mocked(resourceCenterApi.generation).mockReturnValue(new Promise(done=>{resolve=done;}));const {notify,rerender}=setup();
    act(()=>watchGenerationArchive('t1','w1',true));const signal=vi.mocked(resourceCenterApi.generation).mock.calls[0][1]!;
    rerender({scope:'w2'});expect(signal.aborted).toBe(true);await act(async()=>resolve(result('succeeded',['late'])));expect(notify).not.toHaveBeenCalled();
  });
  it('stops after repeated failures rather than polling forever',async()=>{
    vi.mocked(resourceCenterApi.generation).mockRejectedValue(new Error('not found'));const {notify}=setup();await act(async()=>watchGenerationArchive('t1','w1'));
    await act(async()=>{await vi.advanceTimersByTimeAsync(120000);});expect(resourceCenterApi.generation).toHaveBeenCalledTimes(10);expect(notify).toHaveBeenCalledOnce();expect(notify).toHaveBeenCalledWith(expect.stringContaining('状态读取失败'),expect.objectContaining({tone:'error',duration:3500}));
  });
  it('reports failed tasks once and still archives late partial output',async()=>{
    vi.mocked(resourceCenterApi.generation).mockResolvedValueOnce(result('failed',[])).mockResolvedValue(result('failed',['partial']));const {notify}=setup();await act(async()=>watchGenerationArchive('t1','w1',true));
    await act(async()=>vi.advanceTimersByTimeAsync(12000));expect(notify.mock.calls.filter(([,options])=>options.tone==='error')).toHaveLength(1);expect(notify).toHaveBeenCalledWith('1 条生成视频已保存到资源中心',{duration:3500});
  });
  it('reports completed tasks without archived output but does not report cancellation as failure',async()=>{
    vi.mocked(resourceCenterApi.generation).mockResolvedValue(result('succeeded',[]));const {notify}=setup();await act(async()=>watchGenerationArchive('t1','w1',true));await act(async()=>vi.advanceTimersByTimeAsync(180000));
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('未确认资源入库'),expect.objectContaining({tone:'error'}));notify.mockClear();vi.mocked(resourceCenterApi.generation).mockResolvedValue(result('cancelled',[]));await act(async()=>watchGenerationArchive('t2','w1',true));await act(async()=>vi.advanceTimersByTimeAsync(180000));expect(notify).not.toHaveBeenCalled();
  });
});

