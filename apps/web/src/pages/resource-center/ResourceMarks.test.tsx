import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceMarks } from './ResourceMarks';
import { resourceCenterApi, type ResourceItem } from '../../services/resource-center-api';
import { videoFavoritesApi, videoLikesApi } from '../../services/video-favorites-api';
const notify=vi.hoisted(()=>vi.fn());
vi.mock('../../app/usePlatformState',()=>({useOptionalPlatformState:()=>({notify})}));
vi.mock('../../services/resource-center-api',async original=>({...await original<typeof import('../../services/resource-center-api')>(),resourceCenterApi:{detail:vi.fn()}}));
vi.mock('../../services/video-favorites-api',()=>({videoFavoritesApi:{set:vi.fn()},videoLikesApi:{set:vi.fn()}}));
const video={id:'r1',title:'素材',category:'video',materialId:'m1',favorite:false,liked:false,sources:[]} as unknown as ResourceItem;
function setup(item=video){const cache=new QueryClient();return{cache,...render(<QueryClientProvider client={cache}><ResourceMarks item={item}/></QueryClientProvider>)};}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(resourceCenterApi.detail).mockResolvedValue(video);});
describe('gallery independent marks',()=>{
  it('authorizes detail once on a click, saves only that mark and waits for acknowledgement',async()=>{
    let resolve!:(value:{id:string;liked:boolean;resourceCenter:{saved:boolean;itemId:string}})=>void;
    vi.mocked(videoLikesApi.set).mockReturnValue(new Promise(done=>{resolve=done;}));setup();
    expect(resourceCenterApi.detail).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'喜欢 素材'}));
    await waitFor(()=>expect(videoLikesApi.set).toHaveBeenCalledWith('m1',true,expect.any(AbortSignal)));expect(notify).not.toHaveBeenCalled();
    await act(async()=>resolve({id:'m1',liked:true,resourceCenter:{saved:true,itemId:'r1'}}));
    expect(notify).toHaveBeenCalledWith('已保存到资源中心',{duration:3500});expect(videoFavoritesApi.set).not.toHaveBeenCalled();
  });
  it('clears all like sources while preserving favorite sources and never announces removal',async()=>{
    const marked={...video,liked:true,favorite:true,sources:[{type:'like',id:'original'},{type:'like',id:'reference'},{type:'favorite',id:'original'}]} as ResourceItem;
    vi.mocked(resourceCenterApi.detail).mockResolvedValue(marked);vi.mocked(videoLikesApi.set).mockResolvedValue({id:'original',liked:false});setup(marked);
    fireEvent.click(screen.getByRole('button',{name:'喜欢 素材'}));await waitFor(()=>expect(videoLikesApi.set).toHaveBeenCalledTimes(2));
    expect(videoLikesApi.set).toHaveBeenCalledWith('original',false,expect.any(AbortSignal));expect(videoLikesApi.set).toHaveBeenCalledWith('reference',false,expect.any(AbortSignal));expect(videoFavoritesApi.set).not.toHaveBeenCalled();expect(notify).not.toHaveBeenCalled();
  });
  it('does not mutate a stale unauthorized item and exposes an actionable failure',async()=>{
    vi.mocked(resourceCenterApi.detail).mockRejectedValue(Error('素材已下架'));setup();fireEvent.click(screen.getByRole('button',{name:'收藏 素材'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('素材已下架');expect(videoFavoritesApi.set).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('素材已下架'),expect.objectContaining({duration:3500,tone:'error'}));
  });
  it('aborts a mutation when the scoped gallery is unmounted',async()=>{
    let resolve!:(value:{id:string;liked:boolean})=>void;vi.mocked(videoLikesApi.set).mockReturnValue(new Promise(done=>{resolve=done;}));const {unmount}=setup();
    fireEvent.click(screen.getByRole('button',{name:'喜欢 素材'}));await waitFor(()=>expect(videoLikesApi.set).toHaveBeenCalled());
    const signal=vi.mocked(videoLikesApi.set).mock.calls[0][2]!;unmount();expect(signal.aborted).toBe(true);await act(async()=>resolve({id:'m1',liked:true}));expect(notify).not.toHaveBeenCalled();
  });
});
