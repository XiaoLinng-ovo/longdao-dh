import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { defaultPersistedWorkflow } from './types';
import { defaultVideoMaterialsDraft } from './workflow-drafts';
import type { VideoMaterialsPageProps } from '../pages/video-materials/VideoMaterialsPage';
import type { ComponentProps } from 'react';
import type { ProductSelectionPage } from '../pages/product-selection/ProductSelectionPage';
import type { VideoDownloadBatch } from '../services/video-download-api';
import type { VideoMaterial } from '../features/workspace/types';

const mocks=vi.hoisted(()=>({session:{id:'user-a',workspaceId:'workspace-a'},active:vi.fn(),get:vi.fn(),create:vi.fn(),resume:vi.fn(),acknowledge:vi.fn(),listVideos:vi.fn(),selectedVideos:undefined as VideoMaterial[]|undefined}));
vi.mock('../services/video-download-api',()=>({videoDownloadApi:mocks}));
vi.mock('../services/api-client',async importOriginal=>{
 const actual=await importOriginal<typeof import('../services/api-client')>();
 return {...actual,apiMode:'server',apiClient:{...actual.apiClient,videos:{...actual.apiClient.videos,list:mocks.listVideos}}};
});
vi.mock('../pages/product-selection/ProductSelectionPage',()=>({ProductSelectionPage:(props:ComponentProps<typeof ProductSelectionPage>)=><>
 <button onClick={props.onConfirm}>确认选品</button><button onClick={()=>props.onApplySnapshot?.(['snapshot-product'])}>应用快照</button>
 <button onClick={()=>props.onApplySnapshot?.([...props.selectedProductIds].reverse())}>相同快照</button>
 <button onClick={()=>props.onSelectedProductIdsChange([])}>清空选品</button>
</>}));
vi.mock('../pages/video-materials/VideoMaterialsPage',()=>({VideoMaterialsPage:(props:VideoMaterialsPageProps)=><>{props.headerActions}<span data-testid="initial-scope">{props.initialView}</span><button
 data-testid="video.confirm" disabled={props.confirmDisabled||(!props.selectedVideoIds.length&&!props.confirmWithoutSelection)}
 onClick={()=>props.onConfirm(mocks.selectedVideos)}>{props.confirmLabel}</button>{props.onBulkDownload&&<button data-testid="video.bulk-download" disabled={props.bulkDownloadDisabled} onClick={props.onBulkDownload}>批量下载并上传全部未入库视频</button>}</>}));
const {ProductRoute,VideoRoute}=await import('./routes');
vi.mock('../features/auth/auth-session',()=>({useOptionalAuthSession:()=>({session:mocks.session})}));

function CreationIntent(){const location=useLocation();return <output aria-label="新建意图">{String(location.state?.newCreation===true)}</output>;}
function renderWithQueryClient(ui:ReactNode){
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(()=>{vi.resetAllMocks();mocks.session={id:'user-a',workspaceId:'workspace-a'};mocks.selectedVideos=undefined;localStorage.clear();});
function bulkBatch(sourceIds:string[],ready:boolean,id='bulk-a'):VideoDownloadBatch{
 return {id,workspaceId:'workspace-a',purpose:'bulk',ready,agent:{state:'disabled',detail:'无需执行器',online:false},jobs:sourceIds.map((sourceId,index)=>({
  id:id+'-job-'+index,batchId:id,sourceId,sourceUrl:'https://www.douyin.com/video/'+index,
  productId:'product-'+index,title:'商品原视频 '+index,mode:'browser',status:ready?'succeeded':'awaiting_rpa',
  attempts:0,error:null,materialId:ready?id+'-material-'+index:null,
 }))};
}
describe('素材下载按钮反馈',()=>{
 it.each(['workspace_ready','not_ready'] as const)('普通裂变拦截未关联商品的 %s 素材',async(ingestState)=>{
  mocks.active.mockResolvedValue(null);
  mocks.selectedVideos=[{id:'reference',productId:'',ingestState} as VideoMaterial];
  const patch=vi.fn(),notify=vi.fn();
  renderWithQueryClient(<MemoryRouter><VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:['reference']}} patch={patch} notify={notify} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('video.confirm')).toBeEnabled());
  fireEvent.click(screen.getByTestId('video.confirm'));
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('未关联商品'));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
 });
 it('只恢复当前账号和空间的批量队列，不继承旧版无归属缓存',async()=>{
  const queue={items:[{sourceId:'old-source',productId:'old-product'}],completed:0,total:1};
  for(const key of ['longdao.video-bulk-download.v2','longdao.video-bulk-download.v3:user-b:workspace-a','longdao.video-bulk-download.v3:user-a:workspace-b'])localStorage.setItem(key,JSON.stringify(queue));
  mocks.active.mockResolvedValue(null);
  renderWithQueryClient(<MemoryRouter><VideoRoute state={defaultPersistedWorkflow} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('video.bulk-download')).toBeEnabled());
  expect(mocks.create).not.toHaveBeenCalled();
  expect(localStorage.getItem('longdao.video-bulk-download.v2')).not.toBeNull();
 });
 it('刷新后恢复本空间剩余队列',async()=>{
  localStorage.setItem('longdao.video-bulk-download.v3:user-a:workspace-a',JSON.stringify({items:[{sourceId:'done',productId:'p'},{sourceId:'remaining',productId:'p'}],completed:1,total:2}));
  mocks.active.mockResolvedValue(null);mocks.create.mockResolvedValue(bulkBatch(['remaining'],false));
  renderWithQueryClient(<MemoryRouter><VideoRoute state={defaultPersistedWorkflow} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledWith(['remaining'],['p'],expect.any(String),'bulk'));
 });
 it('切换空间后丢弃旧空间尚未返回的批量列表，不向新空间提交旧素材',async()=>{
  let resolve!:(items:unknown[])=>void;mocks.active.mockResolvedValue(null);
  mocks.listVideos.mockImplementation(()=>new Promise(value=>{resolve=value;}));
  const props={state:defaultPersistedWorkflow,patch:vi.fn(),notify:vi.fn(),startAction:vi.fn(),finishAction:vi.fn()};
  const view=renderWithQueryClient(<MemoryRouter><VideoRoute {...props}/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('video.bulk-download')).toBeEnabled());
  fireEvent.click(screen.getByTestId('video.bulk-download'));
  mocks.session={id:'user-a',workspaceId:'workspace-b'};
  view.rerender(<QueryClientProvider client={new QueryClient()}><MemoryRouter><VideoRoute {...props}/></MemoryRouter></QueryClientProvider>);
  resolve([{id:'old-source',productId:'old-product',sourceUrl:'https://example.com/video.mp4'}]);
  await waitFor(()=>expect(mocks.active).toHaveBeenCalledTimes(2));
  expect(mocks.create).not.toHaveBeenCalled();
 });
 it.each(['failed','cancelled'] as const)('历史 %s 终态不阻断新选择创建下载',async(status)=>{
  const old={...bulkBatch(['old-source'],false),purpose:'selection' as const};old.jobs[0].status=status;
  mocks.active.mockResolvedValue(old);mocks.create.mockResolvedValue({...bulkBatch(['new-source'],false),purpose:'selection'});
  renderWithQueryClient(<MemoryRouter><VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:['new-source'],selectedProductIds:['new-product']}} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('video.confirm')).toBeEnabled());
  expect(screen.getByTestId('video.bulk-download')).toBeEnabled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId('video.confirm'));
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledWith(['new-source'],['new-product'],expect.any(String)));
 });
 it('已就绪的当前选择可以越过历史失败直接进入裂变，不重复下载',async()=>{
  const old=bulkBatch(['old-source'],false);old.jobs[0].status='failed';mocks.active.mockResolvedValue(old);
  mocks.selectedVideos=[{id:'ready-source',productId:'p1',assetId:'asset-a',title:'已入库',creatorName:'test',platform:'抖音',views:1,conversionRate:1,durationSeconds:10,ingestState:'workspace_ready'}];
  const patch=vi.fn();
  renderWithQueryClient(<MemoryRouter initialEntries={['/video-materials']}><Routes><Route path="/video-materials" element={<VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:['ready-source']}} patch={patch} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/>}/><Route path="/content-fission" element={<div>当前选择已进入裂变<CreationIntent/></div>}/></Routes></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('video.confirm')).toBeEnabled());fireEvent.click(screen.getByTestId('video.confirm'));
  expect(await screen.findByText('当前选择已进入裂变')).toBeInTheDocument();expect(screen.getByLabelText('新建意图')).toHaveTextContent('true');expect(mocks.create).not.toHaveBeenCalled();
  expect(patch).toHaveBeenCalledWith({currentStep:'fission',approved:false});
 });
 it('不完整的当前选择元数据不能被当成全部就绪',async()=>{
  mocks.active.mockResolvedValue(null);mocks.selectedVideos=[];mocks.create.mockResolvedValue({...bulkBatch(['source-a'],false),purpose:'selection'});
  renderWithQueryClient(<MemoryRouter><VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:['source-a']}} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('video.confirm')).toBeEnabled());fireEvent.click(screen.getByTestId('video.confirm'));
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledTimes(1));
 });
 it('历史成功批次与当前选择不一致时不会替换选择或跳转',async()=>{
  mocks.active.mockResolvedValue({...bulkBatch(['old-source'],true),purpose:'selection'});mocks.acknowledge.mockResolvedValue({id:'bulk-a'});
  const patch=vi.fn(),notify=vi.fn();
  renderWithQueryClient(<MemoryRouter><VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:['new-source']}} patch={patch} notify={notify} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await screen.findByRole('button',{name:'查看下载任务 1 / 1'});
  expect(notify).not.toHaveBeenCalled();expect(mocks.acknowledge).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
 });
 it('规范化选择相同时保留混合选择中所有素材回执',async()=>{
  const batch={...bulkBatch(['source-a','source-b'],true),purpose:'selection' as const,selection:{sourceIds:['source-b','source-a'],productIds:['p1']}};
  mocks.active.mockResolvedValue(batch);mocks.resume.mockResolvedValue(batch);mocks.acknowledge.mockResolvedValue({id:batch.id});const patch=vi.fn();
  renderWithQueryClient(<MemoryRouter initialEntries={['/video-materials']}><Routes><Route path="/video-materials" element={<VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:['source-a','source-b'],selectedProductIds:['p1']}} patch={patch} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/>}/><Route path="/content-fission" element={<div>完整选择进入裂变<CreationIntent/></div>}/></Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button',{name:'查看下载任务 2 / 2'}));
  expect(patch).not.toHaveBeenCalled();fireEvent.click(screen.getByText('使用已就绪素材'));
  await screen.findByText('完整选择进入裂变');expect(patch).toHaveBeenCalledWith(expect.objectContaining({selectedVideoIds:batch.jobs.map(job=>job.materialId)}));
 });
 it.each(['确认选品','应用快照','相同快照'])('%s 后直接进入关联素材，只有更换商品才清空视频',async(button)=>{
  mocks.active.mockResolvedValue(null);
  const patch=vi.fn();
  const props={state:{...defaultPersistedWorkflow,selectedProductIds:['product-a','product-b'],selectedVideoIds:['video-a'],approved:true},patch,notify:vi.fn(),startAction:vi.fn(),finishAction:vi.fn()};
  renderWithQueryClient(<MemoryRouter initialEntries={['/product-selection']}><Routes>
   <Route path="/product-selection" element={<ProductRoute {...props}/>}/>
   <Route path="/video-materials" element={<VideoRoute {...props}/>}/>
  </Routes></MemoryRouter>);
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button',{name:button}));
  expect(await screen.findByTestId('initial-scope')).toHaveTextContent('selected');
  const update=patch.mock.calls[0][0];
  expect(update).toMatchObject({currentStep:'video',videoMaterials:{view:'selected',period:'全部周期'}});
  if(button==='应用快照') expect(update).toMatchObject({selectedVideoIds:[],approved:false});
  else {
   expect(update).not.toHaveProperty('selectedVideoIds');
   expect(update).not.toHaveProperty('approved');
  }
 });
 it('显式清空商品时清除关联视频，但不会在打开页面时自动清空',()=>{
  const patch=vi.fn();
  renderWithQueryClient(<MemoryRouter><ProductRoute state={{...defaultPersistedWorkflow,selectedProductIds:['product-a'],selectedVideoIds:['video-a']}} patch={patch} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'清空选品'}));
  expect(patch).toHaveBeenCalledWith({selectedProductIds:[],selectedVideoIds:[],approved:false,currentStep:'product'});
 });
 it('直接打开素材库仍允许独立浏览，不受历史选品影响',async()=>{
  mocks.active.mockResolvedValue(null);
  renderWithQueryClient(<MemoryRouter><VideoRoute state={defaultPersistedWorkflow} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  expect(screen.getByTestId('initial-scope')).toHaveTextContent('library');
  await waitFor(()=>expect(mocks.active).toHaveBeenCalled());
 });
 it('从全部素材库改为按商品匹配时，不保留另一范围的视频勾选',()=>{
  const patch=vi.fn();
  renderWithQueryClient(<MemoryRouter><ProductRoute state={{...defaultPersistedWorkflow,selectedProductIds:['product-a'],selectedVideoIds:['unrelated-video'],videoMaterials:defaultVideoMaterialsDraft}} patch={patch} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'确认选品'}));
  expect(patch).toHaveBeenCalledWith(expect.objectContaining({selectedVideoIds:[],approved:false,videoMaterials:expect.objectContaining({view:'selected'})}));
 });
 it('刷新后即使未勾选素材，也可查看已有任务而非永久禁用按钮',async()=>{
  mocks.active.mockResolvedValue({id:'batch-a',purpose:'selection',ready:false,workspaceId:'workspace-a',
   agent:{online:false,state:'disabled',detail:'无需执行器'},
   jobs:[{id:'job-a',title:'原视频',mode:'resolve',status:'queued'}]});
  renderWithQueryClient(<MemoryRouter><VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:[]}}
   patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await screen.findByRole('button',{name:'查看下载任务 0 / 1'});
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  const confirm=screen.getByTestId('video.confirm');
  expect(confirm).toHaveTextContent('查看素材准备进度');
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  expect(screen.getByRole('dialog',{name:'原视频下载任务'})).toBeVisible();
  expect(mocks.create).not.toHaveBeenCalled();
 });
 it('点击创建失败后直接显示错误并允许重试',async()=>{
  mocks.active.mockResolvedValue(null);
  mocks.create.mockRejectedValue(new Error('原视频对应的商品编号不同'));
  renderWithQueryClient(<MemoryRouter><VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:['source-a'],selectedProductIds:['product-a']}}
   patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('video.confirm')).toBeEnabled());
  fireEvent.click(screen.getByTestId('video.confirm'));
  expect(await screen.findByRole('alert')).toHaveTextContent('原视频对应的商品编号不同');
  expect(screen.getByRole('dialog',{name:'原视频下载任务'})).toBeVisible();
  expect(screen.getByTestId('video.confirm')).toBeEnabled();
  expect(mocks.create).toHaveBeenCalledWith(['source-a'],['product-a'],expect.any(String));
 });
 it('未勾选素材时可把全部待入库视频按每批 50 条提交，跳过已入库素材',async()=>{
  mocks.active.mockResolvedValue(null);
  mocks.acknowledge.mockResolvedValue({id:'bulk-a'});
  const eligible=Array.from({length:55},(_,index)=>({id:'source-'+index,productId:'product-'+index,sourceUrl:'https://www.douyin.com/video/'+index,downloadStatus:'link_only'}));
  mocks.listVideos.mockResolvedValue([...eligible,{id:'already-local',productId:'product-existing',sourceUrl:'https://www.douyin.com/video/existing',assetId:'asset-existing'},{id:'already-downloaded',productId:'product-downloaded',sourceUrl:'https://www.douyin.com/video/downloaded',downloadStatus:'downloaded',assetId:'asset-downloaded',ingestState:'workspace_ready'}]);
  mocks.create.mockImplementation(async(sourceIds:string[])=>bulkBatch(sourceIds,false));
  renderWithQueryClient(<MemoryRouter><VideoRoute state={defaultPersistedWorkflow} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  const button=await screen.findByTestId('video.bulk-download');
  await waitFor(()=>expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledTimes(1));
  expect(mocks.listVideos).toHaveBeenCalledWith(expect.objectContaining({period:'全部周期'}));
  expect(mocks.create.mock.calls[0][0]).toHaveLength(50);
  expect(mocks.create.mock.calls[0][0]).toEqual(eligible.slice(0,50).map(item=>item.id));
  expect(mocks.create.mock.calls[0][3]).toBe('bulk');
  expect(JSON.parse(localStorage.getItem('longdao.video-bulk-download.v3:user-a:workspace-a')??'null')).toMatchObject({completed:0,total:55});
 });
 it('首批完成后自动提交下一批，且批量入库不会跳转裂变页',async()=>{
  mocks.active.mockResolvedValue(null);
  mocks.acknowledge.mockResolvedValue({id:'bulk-a'});
  const eligible=Array.from({length:55},(_,index)=>({id:'source-'+index,productId:'product-'+index,sourceUrl:'https://www.douyin.com/video/'+index,downloadStatus:'link_only'}));
  mocks.listVideos.mockResolvedValue(eligible);
  let call=0;
  mocks.create.mockImplementation(async(sourceIds:string[])=>bulkBatch(sourceIds,call++===0,'bulk-'+call));
  renderWithQueryClient(<MemoryRouter initialEntries={['/video-materials']}><Routes><Route path="/video-materials" element={<VideoRoute state={defaultPersistedWorkflow} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/>}/><Route path="/content-fission" element={<div>不应进入裂变页</div>}/></Routes></MemoryRouter>);
  const button=await screen.findByTestId('video.bulk-download');
  await waitFor(()=>expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledTimes(2));
  expect(mocks.create.mock.calls[0][0]).toHaveLength(50);
  expect(mocks.create.mock.calls[1][0]).toHaveLength(5);
  expect(mocks.create.mock.calls[1][0]).toEqual(eligible.slice(50).map(item=>item.id));
  expect(mocks.create.mock.calls[1][3]).toBe('bulk');
  expect(screen.queryByText('不应进入裂变页')).not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem('longdao.video-bulk-download.v3:user-a:workspace-a')??'null')).toMatchObject({completed:50,total:55});
 });
});
