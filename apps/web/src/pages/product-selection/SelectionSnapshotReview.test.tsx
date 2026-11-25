import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SelectionSnapshotReview } from './SelectionSnapshotReview';
import { resourceCenterApi, type SnapshotDetail } from '../../services/resource-center-api';
const notify=vi.hoisted(()=>vi.fn());
vi.mock('../../app/usePlatformState',()=>({useOptionalPlatformState:()=>({notify})}));
vi.mock('../../services/resource-center-api',async original=>({...await original<typeof import('../../services/resource-center-api')>(),resourceCenterApi:{snapshot:vi.fn(),retrySnapshotImages:vi.fn()}}));
const detail=(status:'pending'|'ready'|'failed'='pending'):SnapshotDetail=>({id:'s1',workspaceId:'w1',name:'保存时的选品',productIds:['p1'],filters:{},sourcePeriod:'近7天',createdBy:'u1',createdAt:'2026-11-19T00:00:00Z',items:[{id:'i1',productId:'p1',productSnapshot:{id:'p1',title:'原商品名'},slot:'p1:main',imageAssetId:status==='ready'?'a1':null,archiveStatus:status,archiveError:status==='failed'?'归档失败':null,archiveAttempts:status==='failed'?3:0,historicalBackfill:false}]});
beforeEach(()=>{vi.resetAllMocks();vi.mocked(resourceCenterApi.retrySnapshotImages).mockResolvedValue({queued:true});});
afterEach(()=>vi.useRealTimers());
describe('frozen snapshot review',()=>{
  it('does not replay a saved toast when reopening a ready snapshot',async()=>{
    vi.mocked(resourceCenterApi.snapshot).mockResolvedValue(detail('ready'));const select=vi.fn(),apply=vi.fn();
    render(<SelectionSnapshotReview id="s1" onSelect={select} onApply={apply}/>);
    await screen.findByText('原商品名');expect(notify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'恢复快照选择'}));expect(select).toHaveBeenCalledWith(['p1']);
    fireEvent.click(screen.getByRole('button',{name:'进入素材推荐'}));expect(apply).toHaveBeenCalledWith(['p1']);
    expect(resourceCenterApi.retrySnapshotImages).not.toHaveBeenCalled();
  });
  it('announces newly completed images once and stops polling on completion',async()=>{
    vi.useFakeTimers();vi.mocked(resourceCenterApi.snapshot).mockResolvedValueOnce(detail()).mockResolvedValue(detail('ready'));
    render(<SelectionSnapshotReview id="s1" watch onSelect={vi.fn()}/>);
    await act(async()=>{});expect(screen.getByText('图片归档中')).toBeInTheDocument();expect(notify).not.toHaveBeenCalled();
    await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
    expect(notify).toHaveBeenCalledWith('1 张快照图片已保存到资源中心',{duration:3500});
    await act(async()=>{await vi.advanceTimersByTimeAsync(6000);});expect(notify).toHaveBeenCalledTimes(1);expect(resourceCenterApi.snapshot).toHaveBeenCalledTimes(2);
  });
  it('arms completion feedback on an explicit retry without pretending submission is a save',async()=>{
    vi.mocked(resourceCenterApi.snapshot).mockResolvedValueOnce(detail('failed')).mockResolvedValue(detail('ready'));
    render(<SelectionSnapshotReview id="s1" onSelect={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'重试失败图片'}));
    await waitFor(()=>expect(notify).toHaveBeenCalledTimes(1));expect(resourceCenterApi.retrySnapshotImages).toHaveBeenCalledWith('s1',expect.any(AbortSignal));
  });
  it('aborts the outstanding request and suppresses a late save toast after leaving',async()=>{
    let resolve!:(value:SnapshotDetail)=>void;vi.mocked(resourceCenterApi.snapshot).mockReturnValue(new Promise(done=>{resolve=done;}));
    const {unmount}=render(<SelectionSnapshotReview id="s1" watch onSelect={vi.fn()}/>);
    const signal=vi.mocked(resourceCenterApi.snapshot).mock.calls[0][1]!;unmount();expect(signal.aborted).toBe(true);
    await act(async()=>resolve(detail('ready')));expect(notify).not.toHaveBeenCalled();
  });
  it('retains the frozen details and offers retry when the read fails',async()=>{
    vi.mocked(resourceCenterApi.snapshot).mockRejectedValueOnce(Error('offline')).mockResolvedValue(detail('failed'));
    render(<SelectionSnapshotReview id="s1" onSelect={vi.fn()}/>);await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button',{name:'刷新快照'}));await screen.findByText('原商品名');expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith(expect.any(String),expect.objectContaining({duration:3500,tone:'error'}));
    vi.mocked(resourceCenterApi.retrySnapshotImages).mockRejectedValueOnce(Error('offline'));fireEvent.click(screen.getByRole('button',{name:'重试失败图片'}));
    await screen.findByText('图片重试提交失败，请稍后重试');expect(screen.getByText('原商品名')).toBeInTheDocument();expect(notify).toHaveBeenCalledTimes(2);
  });
});
