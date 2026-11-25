import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoDownloadPanel, useVideoDownloadFlow } from './VideoDownloadPanel';
import type { VideoDownloadBatch, VideoDownloadPurpose } from '../../services/video-download-api';
const mocks=vi.hoisted(()=>({active:vi.fn(),get:vi.fn(),create:vi.fn(),retry:vi.fn(),cancel:vi.fn(),acknowledge:vi.fn(),upload:vi.fn(),reuse:vi.fn(),supplyUrl:vi.fn(),openBrowserLogin:vi.fn(),continueAfterBrowserLogin:vi.fn(),startBrowserAgent:vi.fn(),resume:vi.fn(),history:vi.fn()}));
vi.mock('../../services/video-download-api',()=>({videoDownloadApi:mocks}));
vi.mock('../../components/ResourcePickerButton', async () => ({ ResourcePickerButton: (await import('../../test/resource-picker-double')).ResourcePickerButtonDouble }));
const batch=(ready=false):VideoDownloadBatch=>({id:'batch-a',workspaceId:'workspace-a',purpose:'selection',ready,agent:{state:'disabled',detail:'无需执行器',online:false},jobs:[{id:'job-a',batchId:'batch-a',sourceId:'source-a',sourceUrl:'https://www.douyin.com/video/123',productId:'product-a',title:'商品原视频',mode:'resolve',status:ready?'succeeded':'queued',attempts:0,error:null,materialId:ready?'ingested-material':null}]});
function Harness({onReady=vi.fn(),onCancel,purpose='selection'}:{onReady?:(value:VideoDownloadBatch)=>void;onCancel?:(value:VideoDownloadBatch)=>void;purpose?:VideoDownloadPurpose}){const flow=useVideoDownloadFlow({enabled:true,onReady,onCancel});return <><button disabled={flow.restoring||flow.busy} onClick={()=>void flow.start(['source-a'],['product-a'],purpose)}>开始下载</button><VideoDownloadPanel flow={flow}/></>;}
beforeEach(()=>{vi.resetAllMocks();mocks.active.mockResolvedValue(null);mocks.acknowledge.mockResolvedValue({id:'batch-a'});});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});
describe('原视频下载确认流程',()=>{
 it('连续十次读取失败后停止查询，保留任务和错误，重新打开可恢复',async()=>{
  vi.useFakeTimers();mocks.active.mockResolvedValue(batch());mocks.get.mockRejectedValue(new Error('网络暂不可用'));
  render(<Harness/>);await act(async()=>{});
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务 0 / 1'}));
  await act(async()=>{await vi.advanceTimersByTimeAsync(19500);});
  expect(mocks.get).toHaveBeenCalledTimes(10);
  expect(screen.getByText('读取下载进度连续失败，已停止自动查询；任务仍保留，可重新打开后继续检查')).toBeVisible();
  await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});expect(mocks.get).toHaveBeenCalledTimes(10);
  expect(mocks.cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'收起下载任务'}));
  mocks.get.mockResolvedValue(batch());fireEvent.click(screen.getByRole('button',{name:'查看下载任务 0 / 1'}));
  await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
  expect(mocks.get).toHaveBeenCalledTimes(11);
  expect(screen.queryByText('读取下载进度连续失败，已停止自动查询；任务仍保留，可重新打开后继续检查')).not.toBeInTheDocument();
 });
 it('reuses an original resource in the existing job and propagates failures to the picker for retry', async () => {
  mocks.active.mockResolvedValue(batch());
  mocks.reuse.mockRejectedValueOnce(new Error('Resource is unavailable')).mockResolvedValueOnce(batch(true));
  const ready = vi.fn(); render(<Harness onReady={ready} />);
  fireEvent.click(await screen.findByRole('button', { name: '查看下载任务 0 / 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'pick-original-video' }));
  expect(await screen.findByTestId('picker-callback-error')).toHaveTextContent('Resource is unavailable');
  expect(ready).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'pick-original-video' }));
  await waitFor(() => expect(ready).toHaveBeenCalledOnce());
  expect(mocks.reuse).toHaveBeenLastCalledWith('batch-a', 'job-a', 'resource-picked');
  expect(mocks.create).not.toHaveBeenCalled();
 });
 it('活动批次静默恢复，不改变焦点或锁定页面，也不启动执行器',async()=>{
  mocks.active.mockResolvedValue(batch());render(<Harness/>);
  const start=screen.getByRole('button',{name:'查看下载任务'});start.focus();
  await screen.findByRole('button',{name:'查看下载任务 0 / 1'});
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();expect(start).toHaveFocus();
  expect(document.body.style.overflow).not.toBe('hidden');expect(mocks.startBrowserAgent).not.toHaveBeenCalled();
 });
 it('恢复失败也不强制弹窗，主动查看时显示错误',async()=>{
  mocks.active.mockRejectedValue(new Error('恢复服务暂不可用'));render(<Harness/>);
  await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务'}));expect(screen.getByRole('alert')).toHaveTextContent('恢复服务暂不可用');
 });
 it('停滞批次停止轮询，显示历史原因，明确继续后复核并复用',async()=>{
  vi.useFakeTimers();const paused=batch();paused.pausedAt=new Date().toISOString();
  paused.jobs[0]={...paused.jobs[0],mode:'browser',status:'awaiting_rpa'};
  paused.browserAgent={state:'needs_action',online:false,detail:'素材存储盘可用空间不足 3GB',lastHeartbeatAt:'2026-11-09T13:00:41Z'};
  mocks.active.mockResolvedValue(paused);mocks.resume.mockResolvedValue(batch(true));const ready=vi.fn();render(<Harness onReady={ready}/>);
  await act(async()=>{});await act(async()=>{await vi.advanceTimersByTimeAsync(130000);});
  expect(mocks.get).not.toHaveBeenCalled();expect(ready).not.toHaveBeenCalled();expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务 0 / 1'}));
  expect(screen.getByText('上次暂停原因：素材存储盘可用空间不足 3GB')).toBeVisible();
  expect(screen.getAllByText(/已暂停，待确认/).length).toBeGreaterThan(0);
  expect(screen.queryByText('启动专用浏览器并继续')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('继续本批任务'));await act(async()=>{});
  expect(mocks.resume).toHaveBeenCalledWith('batch-a');expect(mocks.create).not.toHaveBeenCalled();expect(ready).toHaveBeenCalledTimes(1);
 });
 it('在线标记过期后按离线显示，不能把旧空间不足提示当作当前结果',async()=>{
  const current=batch();current.jobs[0]={...current.jobs[0],mode:'browser',status:'awaiting_rpa'};
  current.browserAgent={state:'needs_action',online:true,detail:'旧磁盘告警',lastHeartbeatAt:new Date(Date.now()-60000).toISOString()};
  mocks.active.mockResolvedValue(current);render(<Harness/>);fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  expect(screen.getByText('专用浏览器：未连接')).toBeVisible();expect(screen.getByText('上次暂停原因：旧磁盘告警')).toBeVisible();
 });
 it('离线保存的登录错误仅作为上次原因，不触发当前登录弹窗',async()=>{
  const current=batch();current.jobs[0]={...current.jobs[0],mode:'browser',status:'awaiting_rpa',error:'需要登录后继续'};
  current.browserAgent={state:'login_required',online:false,detail:'请先登录',lastHeartbeatAt:'2026-11-09T13:00:41Z'};
  mocks.active.mockResolvedValue(current);render(<Harness/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  expect(screen.getByText('上次暂停原因：请先登录')).toBeVisible();expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'启动专用浏览器并继续'})).toBeEnabled();
 });
 it('公共关联结果不显示无关浏览器提示',async()=>{
  const current=batch(true);current.jobs[0].preparationMethod='shared_reference';
  current.browserAgent={state:'offline',detail:'尚未启动专用浏览器下载服务。',online:false};
  mocks.history.mockResolvedValue([{id:'batch-a',purpose:'selection',createdAt:'2026-11-17T00:00:00Z',total:1,succeeded:1,failed:0,active:0}]);
  mocks.get.mockResolvedValue(current);render(<Harness/>);
  await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务'}));
  fireEvent.click(screen.getByRole('button',{name:'历史下载任务'}));
  fireEvent.click(await screen.findByRole('button',{name:'查看该批次'}));
  expect(await screen.findByText(/公共视频已关联，可直接使用/)).toHaveTextContent('未重复上传');
  expect(screen.queryByText('专用浏览器：未连接')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('补传原视频：商品原视频')).not.toBeInTheDocument();
 });
 it('历史失败默认收起，不弹出登录提示，也不确认或取消历史记录',async()=>{
  const failed=batch();failed.jobs[0]={...failed.jobs[0],mode:'browser',status:'failed',error:'需要登录后继续'};
  mocks.active.mockResolvedValue(failed);render(<Harness/>);
  await screen.findByRole('button',{name:'查看下载任务 0 / 1'});
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(mocks.acknowledge).not.toHaveBeenCalled();expect(mocks.cancel).not.toHaveBeenCalled();
 });
 it('抽屉支持焦点循环、遮罩收起和返回触发按钮',async()=>{
  mocks.active.mockResolvedValue(batch());render(<Harness/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  const panel=await screen.findByRole('dialog');expect(panel).toHaveAttribute('aria-modal','true');
  fireEvent.keyDown(panel,{key:'Tab'});expect(screen.getByLabelText('收起下载任务')).toHaveFocus();
  fireEvent.keyDown(screen.getByLabelText('收起下载任务'),{key:'Tab',shiftKey:true});
  expect(document.activeElement).not.toBe(screen.getByLabelText('收起下载任务'));
  fireEvent.mouseDown(screen.getByTestId('video.download.backdrop'));
  const toggle=screen.getByRole('button',{name:'查看下载任务 0 / 1'});toggle.focus();fireEvent.click(toggle);
  fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});expect(toggle).toHaveFocus();
  expect(document.body.style.overflow).not.toBe('hidden');expect(mocks.cancel).not.toHaveBeenCalled();
 });
 it('历史请求导致焦点离开抽屉后仍可按 Escape 收起',async()=>{
  mocks.active.mockResolvedValue(batch());mocks.history.mockReturnValue(new Promise(()=>{}));render(<Harness/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button',{name:'历史下载任务'}));
  expect(screen.getByRole('button',{name:'正在读取历史任务…'})).toBeDisabled();
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body,{key:'Escape'});
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(mocks.cancel).not.toHaveBeenCalled();
 });
 it('显式查看历史成功批次不会触发裂变或确认记录',async()=>{
  mocks.history.mockResolvedValue([{id:'batch-a',purpose:'selection',createdAt:'2026-11-12T00:00:00Z',total:1,succeeded:1,failed:0,active:0}]);
  mocks.get.mockResolvedValue(batch(true));const ready=vi.fn();render(<Harness onReady={ready}/>);
  await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务'}));
  fireEvent.click(screen.getByRole('button',{name:'历史下载任务'}));
  fireEvent.click(await screen.findByRole('button',{name:'查看该批次'}));
  await screen.findByText(/原视频已入库/);expect(ready).not.toHaveBeenCalled();expect(mocks.acknowledge).not.toHaveBeenCalled();
 });
 it('批量入库以 bulk 用途创建任务，并显示专用标题',async()=>{
  mocks.create.mockResolvedValue({...batch(),purpose:'bulk'});
  render(<Harness purpose="bulk"/>);
  await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());
  fireEvent.click(screen.getByText('开始下载'));
  expect(await screen.findByRole('dialog',{name:'原视频下载任务'})).toHaveTextContent('批量准备原视频');
  expect(mocks.create).toHaveBeenCalledWith(['source-a'],['product-a'],expect.any(String),'bulk');
 });
 it('取消任务时把已取消批次回传给全量队列，避免刷新后继续启动',async()=>{
  const onCancel=vi.fn();
  mocks.active.mockResolvedValue({...batch(),purpose:'bulk'});
  mocks.cancel.mockResolvedValue({...batch(),purpose:'bulk'});
  render(<Harness onCancel={onCancel}/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  fireEvent.click(await screen.findByText('取消本批任务'));
  await waitFor(()=>expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({purpose:'bulk'})));
 });
 it('请求尚未返回时立即展示当前视窗中的创建状态，重复点击不重复提交',async()=>{
  let complete!:(value:VideoDownloadBatch)=>void;
  mocks.create.mockReturnValue(new Promise<VideoDownloadBatch>(resolve=>{complete=resolve;}));
  render(<Harness/>);
  await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());
  fireEvent.click(screen.getByText('开始下载'));
  expect(screen.getByRole('dialog',{name:'原视频下载任务'})).toBeVisible();
  expect(screen.getByText('正在准备视频素材')).toBeInTheDocument();
  expect(screen.getByText('开始下载')).toBeDisabled();
  fireEvent.click(screen.getByText('开始下载'));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  await act(async()=>complete(batch()));
  expect(await screen.findByText(/等待后台领取任务/)).toBeVisible();
  expect(screen.getByRole('progressbar',{name:'视频完成并入库进度'})).not.toHaveAttribute('aria-valuenow');
  expect(screen.getByText('进度待返回')).toBeVisible();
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
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  const panel=await screen.findByRole('dialog',{name:'原视频下载任务'});
  expect(panel).toHaveFocus();
  fireEvent.keyDown(panel,{key:'Escape'});
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务 0 / 1'}));
  expect(screen.getByText(/等待后台领取任务/)).toBeVisible();
  expect(mocks.cancel).not.toHaveBeenCalled();
 });
 it('创建后台任务后保留关联，不等待 RPA，也不会提前进入裂变',async()=>{const ready=vi.fn();mocks.create.mockResolvedValue(batch());render(<Harness onReady={ready}/>);await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());fireEvent.click(screen.getByText('开始下载'));await screen.findByText(/等待后台领取任务/);expect(mocks.create).toHaveBeenCalledWith(['source-a'],['product-a'],expect.any(String));expect(ready).not.toHaveBeenCalled();expect(screen.queryByText(/downloads:browser|RPA|执行器/)).not.toBeInTheDocument();});
 it('成功批次静默恢复，明确使用后才复核并进入下一步',async()=>{const ready=vi.fn();mocks.active.mockResolvedValue(batch(true));mocks.resume.mockResolvedValue(batch(true));render(<Harness onReady={ready}/>);fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 1 / 1'}));expect(ready).not.toHaveBeenCalled();expect(mocks.acknowledge).not.toHaveBeenCalled();fireEvent.click(screen.getByText('使用已就绪素材'));await waitFor(()=>expect(ready).toHaveBeenCalledTimes(1));expect(ready.mock.calls[0][0].jobs[0].materialId).toBe('ingested-material');expect(mocks.acknowledge).toHaveBeenCalledWith('batch-a');});
 it('轮询必须等待所有文件完成，部分成功不会跳转',async()=>{vi.useFakeTimers();const ready=vi.fn();const partial=batch();partial.jobs=[{...batch(true).jobs[0]},{...batch().jobs[0],id:'job-b',title:'第二个原视频'}];mocks.active.mockResolvedValue(partial);mocks.get.mockResolvedValue({...partial,ready:true,jobs:partial.jobs.map(j=>({...j,status:'succeeded',materialId:'file-'+j.id}))});render(<Harness onReady={ready}/>);await act(async()=>{});fireEvent.click(screen.getByText('开始下载'));expect(ready).not.toHaveBeenCalled();await act(async()=>{await vi.advanceTimersByTimeAsync(1600);});expect(ready).toHaveBeenCalledTimes(1);expect(ready.mock.calls[0][0].jobs).toHaveLength(2);});
 it('失败显示原因，可重试及补传；成功后继续同一批次',async()=>{const failed=batch();failed.jobs[0]={...failed.jobs[0],status:'failed',error:'页面未提供下载入口'};mocks.active.mockResolvedValue(failed);mocks.retry.mockResolvedValue(batch());mocks.upload.mockResolvedValue(batch(true));const ready=vi.fn();render(<Harness onReady={ready}/>);fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));await screen.findByText('页面未提供下载入口');expect(ready).not.toHaveBeenCalled();fireEvent.click(screen.getByText('重试'));await waitFor(()=>expect(mocks.retry).toHaveBeenCalledWith('batch-a','job-a'));await waitFor(()=>expect(screen.getByLabelText('补传原视频：商品原视频')).toBeEnabled());fireEvent.change(screen.getByLabelText('补传原视频：商品原视频'),{target:{files:[new File(['mp4'],'source.mp4',{type:'video/mp4'})]}});await waitFor(()=>expect(ready).toHaveBeenCalledTimes(1));expect(mocks.upload).toHaveBeenCalledWith('batch-a','job-a',expect.any(File));});
 it('专用浏览器登录失效时弹窗引导登录并恢复原批次',async()=>{
  const failed=batch();failed.jobs[0]={...failed.jobs[0],mode:'browser',status:'failed',error:'浏览器登录态已失效，请重新登录'};
  failed.browserAgent={state:'needs_action',detail:'浏览器登录态已失效',online:true};mocks.active.mockResolvedValue(failed);
  mocks.openBrowserLogin.mockResolvedValue({...failed,browserAgent:{state:'login_required',detail:'请先登录',online:true}});
  mocks.continueAfterBrowserLogin.mockResolvedValue({...failed,browserAgent:{state:'login_confirmed',detail:'正在恢复下载任务',online:true},jobs:[{...failed.jobs[0],status:'awaiting_rpa',error:null}]});
  render(<Harness/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  const dialog=await screen.findByRole('alertdialog',{name:'需要登录抖音后才能继续下载'});expect(dialog).toHaveTextContent('专用 Edge');expect(dialog).toHaveFocus();
  fireEvent.click(screen.getByRole('button',{name:'打开专用浏览器登录'}));await waitFor(()=>expect(mocks.openBrowserLogin).toHaveBeenCalledWith('batch-a'));
  fireEvent.click(screen.getByRole('button',{name:'登录完成，继续下载'}));await waitFor(()=>expect(mocks.continueAfterBrowserLogin).toHaveBeenCalledWith('batch-a'));
  expect(await screen.findByText(/等待专用浏览器领取任务/)).toBeVisible();expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
 });
 it('Escape 仅关闭上层登录提醒，不会收起抽屉或取消下载任务',async()=>{
  const failed=batch();failed.jobs[0]={...failed.jobs[0],mode:'browser',status:'failed',error:'需要登录后继续'};
  failed.browserAgent={state:'login_required',detail:'请先登录',online:true,lastHeartbeatAt:new Date().toISOString()};
  mocks.active.mockResolvedValue(failed);render(<Harness/>);fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  const notice=await screen.findByRole('alertdialog');fireEvent.keyDown(notice,{key:'Escape'});
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();expect(screen.getByRole('dialog')).toBeVisible();expect(screen.getByRole('dialog')).toHaveFocus();expect(mocks.cancel).not.toHaveBeenCalled();expect(screen.getByText('需要登录后继续')).toBeVisible();
 });
 it('取消任务后清除本批状态，不进入裂变',async()=>{mocks.active.mockResolvedValue(batch());mocks.cancel.mockResolvedValue(batch());const ready=vi.fn();render(<Harness onReady={ready}/>);fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));fireEvent.click(await screen.findByText('取消本批任务'));await waitFor(()=>expect(screen.queryByTestId('video.download.panel')).not.toBeInTheDocument());expect(mocks.cancel).toHaveBeenCalledWith('batch-a');expect(ready).not.toHaveBeenCalled();});
 it('创建请求失败后重试使用相同幂等键，避免网络中断造成重复批次',async()=>{mocks.create.mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce(batch());render(<Harness/>);await waitFor(()=>expect(screen.getByText('开始下载')).toBeEnabled());fireEvent.click(screen.getByText('开始下载'));await screen.findByText('网络中断');fireEvent.click(screen.getByText('开始下载'));await screen.findByText(/等待后台领取任务/);expect(mocks.create.mock.calls[0][2]).toBe(mocks.create.mock.calls[1][2]);});
 it('解析受限后补充直链，继续原任务且不提前进入裂变',async()=>{
  const failed=batch();failed.jobs[0]={...failed.jobs[0],status:'failed',error:'原视频需要登录'};
  mocks.active.mockResolvedValue(failed);mocks.supplyUrl.mockResolvedValue(batch());const ready=vi.fn();render(<Harness onReady={ready}/>);fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  await screen.findByText('原视频需要登录');fireEvent.click(screen.getByText('补充视频直链'));
  fireEvent.change(screen.getByLabelText('视频文件直链：商品原视频'),{target:{value:'https://media.example/video.mp4'}});
  fireEvent.click(screen.getByText('使用直链下载'));
  await waitFor(()=>expect(mocks.supplyUrl).toHaveBeenCalledWith('batch-a','job-a','https://media.example/video.mp4'));
  expect(ready).not.toHaveBeenCalled();expect(await screen.findByText(/等待后台领取任务/)).toBeInTheDocument();
 });
 it('分别显示后台队列和专用浏览器队列，并展示浏览器心跳',async()=>{
  const current=batch();
  current.browserAgent={state:'ready',detail:'专用浏览器在线',online:true,lastHeartbeatAt:new Date(Date.now()-5000).toISOString()};
  current.jobs=[
   {...current.jobs[0],id:'job-browser',title:'浏览器任务',mode:'browser',status:'awaiting_rpa'},
   {...current.jobs[0],id:'job-queue',title:'后台任务',mode:'resolve',status:'queued'},
  ];
  mocks.active.mockResolvedValue(current);
  render(<Harness/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 2'}));
  expect(await screen.findByText(/等待专用浏览器领取任务/)).toBeVisible();
  expect(screen.getByText(/等待后台领取任务/)).toBeVisible();
  const agent=screen.getByText('专用浏览器：在线').closest('[role="status"]');
  expect(agent).toHaveTextContent('最近心跳：5 秒前');
 });
 it('浏览器执行器离线时提供恢复入口并恢复现有批次',async()=>{
  const current=batch();current.jobs[0]={...current.jobs[0],mode:'browser',status:'awaiting_rpa'};
  current.browserAgent={state:'offline',detail:'本机 RPA 执行器已停止',online:false,lastHeartbeatAt:null};
  mocks.active.mockResolvedValue(current);mocks.startBrowserAgent.mockResolvedValue({...current,browserAgent:{state:'ready',detail:'执行器正在处理',online:true}});
  render(<Harness/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  fireEvent.click(await screen.findByRole('button',{name:'启动专用浏览器并继续'}));
  await waitFor(()=>expect(mocks.startBrowserAgent).toHaveBeenCalledWith('batch-a'));
  expect(await screen.findByText('专用浏览器：在线')).toBeVisible();
  expect(mocks.create).not.toHaveBeenCalled();
 });
 it('视频没有官方下载入口时显示普通失败，不弹出登录对话框',async()=>{
  const failed=batch();
  failed.jobs[0]={...failed.jobs[0],mode:'browser',status:'failed',error:'该视频在抖音网页未开放官方下载入口，请在平台中上传本地视频。'};
  failed.browserAgent={state:'needs_action',detail:'该视频在抖音网页未开放官方下载入口，请在平台中上传本地视频。',online:true};
  mocks.active.mockResolvedValue(failed);
  render(<Harness/>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  const messages=await screen.findAllByText('该视频在抖音网页未开放官方下载入口，请在平台中上传本地视频。');
  expect(messages[0]).toBeVisible();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(screen.getByLabelText('补传原视频：商品原视频')).toBeEnabled();
 });
 it('拒绝不合法直链后保留任务与输入，仍可补传文件',async()=>{
  const failed=batch();failed.jobs[0]={...failed.jobs[0],status:'failed'};mocks.active.mockResolvedValue(failed);mocks.supplyUrl.mockRejectedValue(new Error('不能使用内网地址'));render(<Harness/>);fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 0 / 1'}));
  fireEvent.click(await screen.findByText('补充视频直链'));const input=screen.getByLabelText('视频文件直链：商品原视频');
  fireEvent.change(input,{target:{value:'http://127.0.0.1/video.mp4'}});fireEvent.click(screen.getByText('使用直链下载'));
  expect(await screen.findByRole('alert')).toHaveTextContent('不能使用内网地址');expect(input).toHaveValue('http://127.0.0.1/video.mp4');expect(screen.getByLabelText('补传原视频：商品原视频')).toBeEnabled();
 });
 it('取消期间返回的旧进度不能恢复已取消任务或触发裂变',async()=>{
  vi.useFakeTimers();mocks.active.mockResolvedValue(batch());mocks.cancel.mockResolvedValue(batch());
  let resolve!:(value:VideoDownloadBatch)=>void;mocks.get.mockReturnValue(new Promise<VideoDownloadBatch>(done=>{resolve=done;}));const ready=vi.fn();render(<Harness onReady={ready}/>);
  await act(async()=>{});await act(async()=>{await vi.advanceTimersByTimeAsync(1600);});
  fireEvent.click(screen.getByRole('button',{name:'查看下载任务 0 / 1'}));
  fireEvent.click(screen.getByText('取消本批任务'));await act(async()=>{});await act(async()=>resolve(batch(true)));
  expect(screen.queryByTestId('video.download.panel')).not.toBeInTheDocument();expect(ready).not.toHaveBeenCalled();
 });
});
