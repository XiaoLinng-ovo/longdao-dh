import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { useSnapshotArchiveNotifications, watchSnapshotArchive } from './useSnapshotArchiveNotifications';
import { resourceCenterApi, type SnapshotDetail } from '../services/resource-center-api';
vi.mock('../services/resource-center-api',async original=>({...await original<typeof import('../services/resource-center-api')>(),resourceCenterApi:{snapshot:vi.fn()}}));
const result=(status:string)=>({items:[{archiveStatus:status}]} as SnapshotDetail);
function setup(scope='w1'){const cache=new QueryClient(),notify=vi.fn();const wrapper=({children}:{children:ReactNode})=><QueryClientProvider client={cache}>{children}</QueryClientProvider>;return{notify,...renderHook(({scope})=>useSnapshotArchiveNotifications(scope,notify),{initialProps:{scope},wrapper})};}
beforeEach(()=>{vi.resetAllMocks();vi.useFakeTimers();});afterEach(()=>vi.useRealTimers());
describe('session-only archive notifications',()=>{
  it('reports missing and failed frozen images without claiming success',async()=>{
    vi.mocked(resourceCenterApi.snapshot).mockResolvedValue({items:[{archiveStatus:'missing'},{archiveStatus:'failed'}]} as SnapshotDetail);const {notify}=setup();await act(async()=>{watchSnapshotArchive({id:'s1',scope:'w1',ready:0});});
    expect(notify).toHaveBeenCalledOnce();expect(notify).toHaveBeenCalledWith(expect.stringContaining('2 张快照图片保存失败或缺失'),expect.objectContaining({tone:'error',duration:3500}));
  });
  it('bounds consecutive network failures and notifies once before stopping',async()=>{
    vi.mocked(resourceCenterApi.snapshot).mockRejectedValue(Error('offline'));const {notify}=setup();await act(async()=>{watchSnapshotArchive({id:'s1',scope:'w1',ready:0});});await act(async()=>vi.advanceTimersByTimeAsync(120000));
    expect(resourceCenterApi.snapshot).toHaveBeenCalledTimes(10);expect(notify).toHaveBeenCalledOnce();expect(notify).toHaveBeenCalledWith(expect.stringContaining('状态读取失败'),expect.objectContaining({tone:'error',duration:3500}));
  });
  it('never reads or replays historical saves without an explicit operation',()=>{setup();expect(resourceCenterApi.snapshot).not.toHaveBeenCalled();});
  it('deduplicates operation watches and reports new completion once across route changes',async()=>{
    vi.mocked(resourceCenterApi.snapshot).mockResolvedValueOnce(result('pending')).mockResolvedValue(result('ready'));const {notify}=setup();
    await act(async()=>{expect(watchSnapshotArchive({id:'s1',scope:'w1',ready:0})).toBe(true);expect(watchSnapshotArchive({id:'s1',scope:'w1',ready:0})).toBe(true);});
    expect(resourceCenterApi.snapshot).toHaveBeenCalledTimes(1);
    await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
    expect(notify).toHaveBeenCalledWith('1 张快照图片已保存到资源中心',{duration:3500});
    await act(async()=>{await vi.advanceTimersByTimeAsync(9000);});expect(notify).toHaveBeenCalledTimes(1);
  });
  it('cancels watches on workspace change and ignores late server responses',async()=>{
    let resolve!:(value:SnapshotDetail)=>void;vi.mocked(resourceCenterApi.snapshot).mockReturnValue(new Promise(done=>{resolve=done;}));const {notify,rerender}=setup();
    act(()=>{watchSnapshotArchive({id:'s1',scope:'w1',ready:0});});const signal=vi.mocked(resourceCenterApi.snapshot).mock.calls[0][1]!;
    rerender({scope:'w2'});expect(signal.aborted).toBe(true);
    await act(async()=>resolve(result('ready')));expect(notify).not.toHaveBeenCalled();expect(watchSnapshotArchive({id:'s2',scope:'w1',ready:0})).toBe(false);
  });
});
