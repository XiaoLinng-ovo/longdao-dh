import {fireEvent,render,screen,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {resourceCenterApi,type ResourceItem} from '../../services/resource-center-api';
import {ResourceImageSimilarity} from './ResourceImageSimilarity';

vi.mock('../../services/resource-center-api',async original=>({...await original<typeof import('../../services/resource-center-api')>(),resourceCenterApi:{similar:vi.fn(),manage:vi.fn()}}));
vi.mock('../../app/usePlatformState',()=>({useOptionalPlatformState:()=>null}));
const image=(id:string,title:string)=>({id,title,category:'image',assetId:id,coverUrl:'/api/v1/assets/'+id+'/content',status:'ready'} as ResourceItem);
const result={pairs:[{left:image('a','原图'),right:image('b','压缩图'),distance:10}],coverage:{total:2,indexed:2},hasMore:false,nextCursor:null,candidateLimit:500,truncated:false,algorithm:'blockhash-16-rgba256-v1'};
function setup(canManage=true){
  const cache=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}}),close=vi.fn();
  return {...render(<QueryClientProvider client={cache}><ResourceImageSimilarity scope="workspace:user" canManage={canManage} onClose={close}/></QueryClientProvider>),close};
}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(resourceCenterApi.similar).mockResolvedValue(result);});
describe('manual image similarity review',()=>{
  it('requires a second confirmation and hides only selected personal resources',async()=>{
    vi.mocked(resourceCenterApi.manage).mockResolvedValue({succeeded:['b'],failed:[]});setup();
    fireEvent.click(await screen.findByLabelText('移出 压缩图'));
    fireEvent.click(screen.getByRole('button',{name:'移出所选（1）'}));
    expect(resourceCenterApi.manage).not.toHaveBeenCalled();expect(screen.getByRole('alert')).toHaveTextContent('可在“已移出”中恢复');
    fireEvent.click(screen.getByRole('button',{name:'确认移出'}));
    await waitFor(()=>expect(resourceCenterApi.manage).toHaveBeenCalledWith(['b'],'hide',expect.any(AbortSignal)));
    await waitFor(()=>expect(screen.getByLabelText('移出 压缩图')).not.toBeChecked());
  });
  it('allows read-only comparison without showing destructive controls',async()=>{
    setup(false);expect(await screen.findByAltText('原图')).toBeVisible();expect(screen.getByAltText('压缩图')).toBeVisible();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();expect(screen.queryByRole('button',{name:/移出所选/})).not.toBeInTheDocument();
  });
  it('reports incomplete coverage and resets selection when the threshold changes',async()=>{
    vi.mocked(resourceCenterApi.similar).mockResolvedValue({...result,truncated:true});setup();
    fireEvent.click(await screen.findByLabelText('移出 原图'));
    expect(screen.getByText('当前仅展示有界候选，未覆盖全部组合。')).toBeVisible();
    fireEvent.change(screen.getByLabelText('候选差异上限'),{target:{value:'32'}});
    await waitFor(()=>expect(resourceCenterApi.similar).toHaveBeenLastCalledWith(32,undefined,expect.any(AbortSignal)));
    expect(screen.getByRole('button',{name:'移出所选（0）'})).toBeDisabled();
  });
  it('supports retry after failed lookup without presenting a false empty state',async()=>{
    vi.mocked(resourceCenterApi.similar).mockRejectedValueOnce(Error('offline'));setup();
    await screen.findByText('相似图片读取失败');expect(screen.queryByText('当前范围内没有相似候选')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'重试'}));expect(await screen.findByAltText('原图')).toBeVisible();
  });
  it('blocks duplicate submissions and aborts when the review unmounts',async()=>{
    let signal:AbortSignal|undefined;
    vi.mocked(resourceCenterApi.manage).mockImplementation((_ids,_action,current)=>{signal=current;return new Promise(()=>{});});
    const view=setup();fireEvent.click(await screen.findByLabelText('移出 原图'));
    fireEvent.click(screen.getByRole('button',{name:'移出所选（1）'}));fireEvent.click(screen.getByRole('button',{name:'确认移出'}));
    expect(screen.getByRole('button',{name:'正在移出'})).toBeDisabled();
    fireEvent.keyDown(document.body,{key:'Escape'});expect(view.close).not.toHaveBeenCalled();
    expect(resourceCenterApi.manage).toHaveBeenCalledTimes(1);view.unmount();expect(signal?.aborted).toBe(true);
  });
});

