import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoDownloadPanel, useVideoDownloadFlow } from './VideoDownloadPanel';
import type { VideoDownloadBatch } from '../../services/video-download-api';
const mocks=vi.hoisted(()=>({active:vi.fn(),get:vi.fn(),create:vi.fn(),retry:vi.fn(),cancel:vi.fn(),acknowledge:vi.fn(),upload:vi.fn(),supplyUrl:vi.fn()}));
vi.mock('../../services/video-download-api',()=>({videoDownloadApi:mocks}));
const batch=(ready=false):VideoDownloadBatch=>({id:'batch-a',workspaceId:'workspace-a',ready,agent:{state:'disabled',detail:'无需执行器',online:false},jobs:[{id:'job-a',batchId:'batch-a',sourceId:'source-a',sourceUrl:'https://www.douyin.com/video/123',productId:'product-a',title:'商品原视频',mode:'resolve',status:ready?'succeeded':'queued',attempts:0,error:null,materialId:ready?'ingested-material':null}]});
function Harness({onReady=vi.fn()}:{onReady?:(value:VideoDownloadBatch)=>void}){const flow=useVideoDownloadFlow({enabled:true,onReady});return <><button disabled={flow.restoring||flow.busy} onClick={()=>void flow.start(['source-a'],['product-a'])}>开始下载</button><VideoDownloadPanel flow={flow}/></>;}
beforeEach(()=>{vi.resetAllMocks();mocks.active.mockResolvedValue(null);mocks.acknowledge.mockResolvedValue({id:'batch-a'});});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});
describe('原视频下载确认流程',()=>{
 it('请求尚未返回时立即展示当前视窗中的创建状态，重复点击不重复提交',async()=>{
  let complete!:(value:VideoDownloadBatch)=>void;
  mocks.create.mockReturnValue(new Promise<VideoDownloadBatch>(resolve=>{complete=resolve;}));
  render(<Harness/>);
  await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());
  fireEvent.click(screen.getByText('开始下载'));
  expect(screen.getByRole('dialog',{name:'原视频下载任务'})).toBeVisible();
  expect(screen.getByText('正在创建下载任务…')).toBeInTheDocument();
  expect(screen.getByText('开始下载')).toBeDisabled();
  fireEvent.click(screen.getByText('开始下载'));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  await act(async()=>complete(batch()));
  expect(await screen.findByText('等待后台处理')).toBeVisible();
 });
 it('创建失败在浮窗中显示原因，收起后可重新打开且不重复请求',async()=>{
  mocks.create.mockRejectedValue(new Error('原视频商品编号不匹配'));
  render(<Harness/>);
  await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());
  fireEvent.click(screen.getByText('开始下载'));
  expect(await screen.findByRole('alert')).toHaveTextContent('原视频商品编号不匹配');
  fireEvent.click(screen.getByLabelText('收起下载任务'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务'}));
  expect(screen.getByRole('dialog',{name:'原视频下载任务'})).toBeVisible();
  expect(mocks.create).toHaveBeenCalledTimes(1);
 });
 it('创建请求准备阶段的异常也会显示，按钮恢复可用',async()=>{
  vi.spyOn(crypto,'randomUUID').mockImplementation(()=>{throw new Error('无法创建下载请求标识');});
  render(<Harness/>);
  await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());
  fireEvent.click(screen.getByText('开始下载'));
  expect(await screen.findByRole('alert')).toHaveTextContent('无法创建下载请求标识');
  expect(screen.getByText('开始下载')).toBeEnabled();
  expect(mocks.create).not.toHaveBeenCalled();
 });
 it('收起或按 Escape 不会取消正在等待的下载任务',async()=>{
  mocks.active.mockResolvedValue(batch());
  render(<Harness/>);
  const panel=await screen.findByRole('dialog',{name:'原视频下载任务'});
  expect(panel).toHaveFocus();
  fireEvent.keyDown(panel,{key:'Escape'});
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务 0 / 1'}));
  expect(screen.getByText('等待后台处理')).toBeVisible();
  expect(mocks.cancel).not.toHaveBeenCalled();
 });
 it('创建后台任务后保留关联，不等待 RPA，也不会提前进入裂变',async()=>{const ready=vi.fn();mocks.create.mockResolvedValue(batch());render(<Harness onReady={ready}/>);await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());fireEvent.click(screen.getByText('开始下载'));await screen.findByText('等待后台处理');expect(mocks.create).toHaveBeenCalledWith(['source-a'],['product-a'],expect.any(String));expect(ready).not.toHaveBeenCalled();expect(screen.queryByText(/downloads:browser|RPA|执行器/)).not.toBeInTheDocument();});
 it('刷新恢复未确认的成功批次，只带入真实素材并确认一次',async()=>{const ready=vi.fn();mocks.active.mockResolvedValue(batch(true));render(<Harness onReady={ready}/>);await waitFor(()=>expect(ready).toHaveBeenCalledTimes(1));expect(ready.mock.calls[0][0].jobs[0].materialId).toBe('ingested-material');expect(mocks.acknowledge).toHaveBeenCalledWith('batch-a');});
 it('轮询必须等待所有文件完成，部分成功不会跳转',async()=>{vi.useFakeTimers();const ready=vi.fn();const partial=batch();partial.jobs=[{...batch(true).jobs[0]},{...batch().jobs[0],id:'job-b',title:'第二个原视频'}];mocks.active.mockResolvedValue(partial);mocks.get.mockResolvedValue({...partial,ready:true,jobs:partial.jobs.map(j=>({...j,status:'succeeded',materialId:'file-'+j.id}))});render(<Harness onReady={ready}/>);await act(async()=>{});expect(ready).not.toHaveBeenCalled();await act(async()=>{await vi.advanceTimersByTimeAsync(1600);});expect(ready).toHaveBeenCalledTimes(1);expect(ready.mock.calls[0][0].jobs).toHaveLength(2);});
 it('失败显示原因，可重试及补传；成功后继续同一批次',async()=>{const failed=batch();failed.jobs[0]={...failed.jobs[0],status:'failed',error:'页面未提供下载入口'};mocks.active.mockResolvedValue(failed);mocks.retry.mockResolvedValue(batch());mocks.upload.mockResolvedValue(batch(true));const ready=vi.fn();render(<Harness onReady={ready}/>);await screen.findByText('页面未提供下载入口');expect(ready).not.toHaveBeenCalled();fireEvent.click(screen.getByText('重试'));await waitFor(()=>expect(mocks.retry).toHaveBeenCalledWith('batch-a','job-a'));await waitFor(()=>expect(screen.getByLabelText('补传原视频：商品原视频')).toBeEnabled());fireEvent.change(screen.getByLabelText('补传原视频：商品原视频'),{target:{files:[new File(['mp4'],'source.mp4',{type:'video/mp4'})]}});await waitFor(()=>expect(ready).toHaveBeenCalledTimes(1));expect(mocks.upload).toHaveBeenCalledWith('batch-a','job-a',expect.any(File));});
 it('取消任务后清除本批状态，不进入裂变',async()=>{mocks.active.mockResolvedValue(batch());mocks.cancel.mockResolvedValue(batch());const ready=vi.fn();render(<Harness onReady={ready}/>);fireEvent.click(await screen.findByText('取消本批任务'));await waitFor(()=>expect(screen.queryByTestId('video.download.panel')).not.toBeInTheDocument());expect(mocks.cancel).toHaveBeenCalledWith('batch-a');expect(ready).not.toHaveBeenCalled();});
 it('创建请求失败后重试使用相同幂等键，避免网络中断造成重复批次',async()=>{mocks.create.mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce(batch());render(<Harness/>);await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());fireEvent.click(screen.getByText('开始下载'));await screen.findByText('网络中断');fireEvent.click(screen.getByText('开始下载'));await screen.findByText('等待后台处理');expect(mocks.create.mock.calls[0][2]).toBe(mocks.create.mock.calls[1][2]);});
 it('解析受限后补充直链，继续原任务且不提前进入裂变',async()=>{
  const failed=batch();failed.jobs[0]={...failed.jobs[0],status:'failed',error:'原视频需要登录'};
  mocks.active.mockResolvedValue(failed);mocks.supplyUrl.mockResolvedValue(batch());const ready=vi.fn();render(<Harness onReady={ready}/>);
  await screen.findByText('原视频需要登录');fireEvent.click(screen.getByText('补充视频直链'));
  fireEvent.change(screen.getByLabelText('视频文件直链：商品原视频'),{target:{value:'https://media.example/video.mp4'}});
  fireEvent.click(screen.getByText('使用直链下载'));
  await waitFor(()=>expect(mocks.supplyUrl).toHaveBeenCalledWith('batch-a','job-a','https://media.example/video.mp4'));
  expect(ready).not.toHaveBeenCalled();expect(await screen.findByText('等待后台处理')).toBeInTheDocument();
 });
 it('拒绝不合法直链后保留任务与输入，仍可补传文件',async()=>{
  const failed=batch();failed.jobs[0]={...failed.jobs[0],status:'failed'};mocks.active.mockResolvedValue(failed);mocks.supplyUrl.mockRejectedValue(new Error('不能使用内网地址'));render(<Harness/>);
  fireEvent.click(await screen.findByText('补充视频直链'));const input=screen.getByLabelText('视频文件直链：商品原视频');
  fireEvent.change(input,{target:{value:'http://127.0.0.1/video.mp4'}});fireEvent.click(screen.getByText('使用直链下载'));
  expect(await screen.findByRole('alert')).toHaveTextContent('不能使用内网地址');expect(input).toHaveValue('http://127.0.0.1/video.mp4');expect(screen.getByLabelText('补传原视频：商品原视频')).toBeEnabled();
 });
 it('取消期间返回的旧进度不能恢复已取消任务或触发裂变',async()=>{
  vi.useFakeTimers();mocks.active.mockResolvedValue(batch());mocks.cancel.mockResolvedValue(batch());
  let resolve!:(value:VideoDownloadBatch)=>void;mocks.get.mockReturnValue(new Promise<VideoDownloadBatch>(done=>{resolve=done;}));const ready=vi.fn();render(<Harness onReady={ready}/>);
  await act(async()=>{});await act(async()=>{await vi.advanceTimersByTimeAsync(1600);});
  fireEvent.click(screen.getByText('取消本批任务'));await act(async()=>{});await act(async()=>resolve(batch(true)));
  expect(screen.queryByTestId('video.download.panel')).not.toBeInTheDocument();expect(ready).not.toHaveBeenCalled();
 });
});
