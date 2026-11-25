import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {beforeEach,expect,it,vi} from 'vitest';
import {billingRequest} from '../../services/billing-api';
import {FissionPartialClips} from './FissionPartialClips';
import type {FissionBatchItem} from '../../services/fission-batch-api';
import {saveExport} from '../../services/fission-export';
vi.mock('../../services/fission-export',()=>({saveExport:vi.fn()}));

vi.mock('../../services/billing-api',()=>({billingRequest:vi.fn()}));
const clip={assetId:'saved',variant:1,shot:1,url:'/api/v1/assets/saved/content'};
const item={id:'item',position:0,tasks:[{id:'failed',stage:'generate',status:'failed',variant:1,progress:12}]} as FissionBatchItem;
function open(value=item,disabled=false){
  const retry=vi.fn(),client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  return {...render(<QueryClientProvider client={client}><FissionPartialClips item={value} scope="workspace" disabled={disabled} onRetry={retry}/></QueryClientProvider>),retry,client};
}
beforeEach(()=>{vi.mocked(billingRequest).mockReset();vi.mocked(billingRequest).mockResolvedValue({taskId:'failed',status:'failed',clips:[clip]});});
it('本地后期处理失败仍显示成功镜头并先确认继续处理方案',async()=>{
  const {retry}=open({...item,tasks:[{...item.tasks[0],errorCode:'ORIGINAL_NATIVE_EXACT_DURATION_CONFLICT'}]});
  expect(await screen.findByLabelText('第 1 版 · 镜头 1')).toHaveAttribute('src',expect.stringContaining(clip.url));
  expect(screen.getByRole('button',{name:'下载片段'})).toBeEnabled();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'查看继续处理方案'}));
  expect(retry).toHaveBeenCalledTimes(1);
});
it('失败时成功片段仍可预览下载，点击恢复只发起所选素材的确认流程',async()=>{
  const {retry}=open();
  expect(await screen.findByLabelText('第 1 版 · 镜头 1')).toHaveAttribute('src',expect.stringContaining(clip.url));
  const download=screen.getByRole('button',{name:'下载片段'});
  const fetchVideo=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response('video',{headers:{'content-type':'video/mp4'}}));
  fireEvent.click(download);
  await waitFor(()=>expect(saveExport).toHaveBeenCalledWith(expect.any(Blob),'素材1_版本1_镜头1.mp4'));
  expect(fetchVideo).toHaveBeenCalledWith(expect.stringContaining(clip.url),expect.objectContaining({credentials:'include',signal:expect.any(AbortSignal)}));
  fetchVideo.mockRestore();
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'重试失败部分'}));expect(retry).toHaveBeenCalledTimes(1);
});
it('续跑任务引用相同片段时不会重复展示，暂停时禁止重试',async()=>{
  open({...item,tasks:[...item.tasks,{...item.tasks[0],id:'retry'}]},true);
  await screen.findByRole('button',{name:'下载片段'});
  expect(screen.getAllByRole('button',{name:'下载片段'})).toHaveLength(1);
  expect(screen.getByRole('button',{name:'重试失败部分'})).toBeDisabled();
});
it('生成中也显示已保存片段，但不允许再次启动失败部分',async()=>{
  open({...item,tasks:[...item.tasks,{...item.tasks[0],id:'running',status:'running'}]});
  await screen.findByRole('button',{name:'下载片段'});
  expect(screen.getByRole('button',{name:'重试失败部分'})).toBeDisabled();
});
it('读取失败不会伪装成零成果，可单独重读而不触发生成',async()=>{
  vi.mocked(billingRequest).mockRejectedValueOnce(new Error('网络错误'));
  const {retry}=open();expect(await screen.findByRole('alert')).toHaveTextContent('网络错误');
  expect(screen.queryByText('暂无已保存的成功片段')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'重新读取'}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'下载片段'})).toBeInTheDocument());
  expect(retry).not.toHaveBeenCalled();
});
it('一个历史任务读取失败不隐藏其他任务的成功片段',async()=>{
  vi.mocked(billingRequest).mockRejectedValueOnce(new Error('历史任务不可用'));
  open({...item,tasks:[...item.tasks,{...item.tasks[0],id:'new-task'}]});
  expect(await screen.findByRole('button',{name:'下载片段'})).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('部分任务片段读取失败');
});
it('下载接口错误展示失败原因，不生成伪视频文件',async()=>{
  vi.mocked(saveExport).mockClear();
  const fetchVideo=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response('not allowed',{status:403}));
  open();fireEvent.click(await screen.findByRole('button',{name:'下载片段'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 403');
  expect(saveExport).not.toHaveBeenCalled();
  expect(screen.getByRole('button',{name:'下载片段'})).toBeEnabled();
  fetchVideo.mockRestore();
});
