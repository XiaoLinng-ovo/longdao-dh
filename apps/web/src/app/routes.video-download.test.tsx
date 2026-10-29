import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPersistedWorkflow } from './types';
import { defaultVideoMaterialsDraft } from './workflow-drafts';
import type { VideoMaterialsPageProps } from '../pages/video-materials/VideoMaterialsPage';
import type { ComponentProps } from 'react';
import type { ProductSelectionPage } from '../pages/product-selection/ProductSelectionPage';

const mocks=vi.hoisted(()=>({active:vi.fn(),get:vi.fn(),create:vi.fn(),acknowledge:vi.fn()}));
vi.mock('../services/video-download-api',()=>({videoDownloadApi:mocks}));
vi.mock('../services/api-client',async importOriginal=>({
 ...await importOriginal<typeof import('../services/api-client')>(),apiMode:'server',
}));
vi.mock('../pages/product-selection/ProductSelectionPage',()=>({ProductSelectionPage:(props:ComponentProps<typeof ProductSelectionPage>)=><>
 <button onClick={props.onConfirm}>确认选品</button><button onClick={()=>props.onApplySnapshot?.(['snapshot-product'])}>应用快照</button>
 <button onClick={()=>props.onApplySnapshot?.([...props.selectedProductIds].reverse())}>相同快照</button>
 <button onClick={()=>props.onSelectedProductIdsChange([])}>清空选品</button>
</>}));
vi.mock('../pages/video-materials/VideoMaterialsPage',()=>({VideoMaterialsPage:(props:VideoMaterialsPageProps)=><><span data-testid="initial-scope">{props.initialView}</span><button
 data-testid="video.confirm" disabled={props.confirmDisabled||(!props.selectedVideoIds.length&&!props.confirmWithoutSelection)}
 onClick={props.onConfirm}>{props.confirmLabel}</button></>}));
const {ProductRoute,VideoRoute}=await import('./routes');

beforeEach(()=>vi.resetAllMocks());
describe('素材下载按钮反馈',()=>{
 it.each(['确认选品','应用快照','相同快照'])('%s 后直接进入关联素材，只有更换商品才清空视频',async(button)=>{
  mocks.active.mockResolvedValue(null);
  const patch=vi.fn();
  const props={state:{...defaultPersistedWorkflow,selectedProductIds:['product-a','product-b'],selectedVideoIds:['video-a'],approved:true},patch,notify:vi.fn(),startAction:vi.fn(),finishAction:vi.fn()};
  render(<MemoryRouter initialEntries={['/product-selection']}><Routes>
   <Route path="/product-selection" element={<ProductRoute {...props}/>}/>
   <Route path="/video-materials" element={<VideoRoute {...props}/>}/>
  </Routes></MemoryRouter>);
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:button}));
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
  render(<MemoryRouter><ProductRoute state={{...defaultPersistedWorkflow,selectedProductIds:['product-a'],selectedVideoIds:['video-a']}} patch={patch} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'清空选品'}));
  expect(patch).toHaveBeenCalledWith({selectedProductIds:[],selectedVideoIds:[],approved:false,currentStep:'product'});
 });
 it('直接打开素材库仍允许独立浏览，不受历史选品影响',async()=>{
  mocks.active.mockResolvedValue(null);
  render(<MemoryRouter><VideoRoute state={defaultPersistedWorkflow} patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  expect(screen.getByTestId('initial-scope')).toHaveTextContent('library');
  await waitFor(()=>expect(mocks.active).toHaveBeenCalled());
 });
 it('从全部素材库改为按商品匹配时，不保留另一范围的视频勾选',()=>{
  const patch=vi.fn();
  render(<MemoryRouter><ProductRoute state={{...defaultPersistedWorkflow,selectedProductIds:['product-a'],selectedVideoIds:['unrelated-video'],videoMaterials:defaultVideoMaterialsDraft}} patch={patch} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'确认选品'}));
  expect(patch).toHaveBeenCalledWith(expect.objectContaining({selectedVideoIds:[],approved:false,videoMaterials:expect.objectContaining({view:'selected'})}));
 });
 it('刷新后即使未勾选素材，也可查看已有任务而非永久禁用按钮',async()=>{
  mocks.active.mockResolvedValue({id:'batch-a',ready:false,workspaceId:'workspace-a',
   agent:{online:false,state:'disabled',detail:'无需执行器'},
   jobs:[{id:'job-a',title:'原视频',mode:'resolve',status:'queued'}]});
  render(<MemoryRouter><VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:[]}}
   patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await screen.findByText('等待后台处理');
  fireEvent.click(screen.getByLabelText('收起下载任务'));
  const confirm=screen.getByTestId('video.confirm');
  expect(confirm).toHaveTextContent('查看下载进度');
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  expect(screen.getByRole('dialog',{name:'原视频下载任务'})).toBeVisible();
  expect(mocks.create).not.toHaveBeenCalled();
 });
 it('点击创建失败后直接显示错误并允许重试',async()=>{
  mocks.active.mockResolvedValue(null);
  mocks.create.mockRejectedValue(new Error('原视频对应的商品编号不同'));
  render(<MemoryRouter><VideoRoute state={{...defaultPersistedWorkflow,selectedVideoIds:['source-a'],selectedProductIds:['product-a']}}
   patch={vi.fn()} notify={vi.fn()} startAction={vi.fn()} finishAction={vi.fn()}/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('video.confirm')).toBeEnabled());
  fireEvent.click(screen.getByTestId('video.confirm'));
  expect(await screen.findByRole('alert')).toHaveTextContent('原视频对应的商品编号不同');
  expect(screen.getByRole('dialog',{name:'原视频下载任务'})).toBeVisible();
  expect(screen.getByTestId('video.confirm')).toBeEnabled();
  expect(mocks.create).toHaveBeenCalledWith(['source-a'],['product-a'],expect.any(String));
 });
});
