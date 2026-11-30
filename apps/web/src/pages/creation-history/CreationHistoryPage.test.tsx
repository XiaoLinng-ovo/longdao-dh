import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CreationHistoryPage } from './CreationHistoryPage';
import { creationHistoryApi, type CreationRecord } from '../../services/creation-history-api';

vi.mock('../../features/auth/auth-session',()=>({useAuthSession:()=>({session:{id:'user',workspaceId:'workspace'}})}));
vi.mock('../../services/api-client',()=>({apiMode:'server'}));
vi.mock('../../services/creation-history-api',async importOriginal=>({...(await importOriginal<typeof import('../../services/creation-history-api')>()),creationHistoryApi:{list:vi.fn(),metadata:vi.fn(),copy:vi.fn(),remove:vi.fn(),preparations:vi.fn()}}));
const id='fe2143cb-bb0d-4deb-b7b5-5f6efbb15461';
const record:CreationRecord={id,name:'保存的创作',kind:'product',status:'failed',itemCount:1,planned:2,completed:1,failed:1,createdAt:'2026-11-16T00:00:00Z',lastActivity:'2026-11-16T01:00:00Z',archivedAt:null,copiedFromBatchId:null,hasActiveTasks:false};
const page=<T,>(items:T[])=>({items,total:items.length,pageInfo:{page:1,pageSize:20,totalPages:1,hasNextPage:false,hasPreviousPage:false}});
function open(client=new QueryClient({defaultOptions:{queries:{retry:false}}})){return render(<MemoryRouter initialEntries={['/creation-history']}><QueryClientProvider client={client}><Routes><Route path="/creation-history" element={<CreationHistoryPage/>}/><Route path="/content-fission/batches/:batchId" element={<h2>已打开创作</h2>}/></Routes></QueryClientProvider></MemoryRouter>);}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(creationHistoryApi.list).mockResolvedValue(page([record]));vi.mocked(creationHistoryApi.preparations).mockResolvedValue(page([{id:'prep',name:'保存的复刻资料',imageCount:2,videoCount:1,updatedAt:record.createdAt}]));});
describe('创作记录',()=>{
  it('完整显示批次 ID，按永久链接打开，不创建任务',async()=>{
    open();expect(await screen.findByText(id)).toBeInTheDocument();
    expect(screen.queryByText('我的创作 · 当前企业')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading',{name:'创作记录'})).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'刷新记录'})).toBeInTheDocument();
    expect(screen.getByRole('link',{name:'新建创作'})).toBeInTheDocument();
    expect(screen.getByRole('link',{name:'打开创作'})).toHaveAttribute('href','/content-fission/batches/'+id);
    expect(screen.getByText('1 / 2')).toBeInTheDocument();expect(creationHistoryApi.copy).not.toHaveBeenCalled();
  });
  it('搜索、筛选和归档范围提交给服务端',async()=>{
    open();await screen.findByText(id);
    fireEvent.change(screen.getByRole('textbox',{name:'搜索创作'}),{target:{value:' exact-task-id '}});
    fireEvent.click(screen.getByRole('button',{name:'搜索'}));
    await waitFor(()=>expect(creationHistoryApi.list).toHaveBeenLastCalledWith(expect.objectContaining({q:'exact-task-id',page:1})));
    fireEvent.change(screen.getByLabelText('类型'),{target:{value:'recreation'}});
    fireEvent.click(screen.getByRole('tab',{name:'已归档'}));
    await waitFor(()=>expect(creationHistoryApi.list).toHaveBeenLastCalledWith(expect.objectContaining({kind:'recreation',archived:true})));
  });
  it('重命名窗口支持焦点循环、取消和保存',async()=>{
    open();const rename=await screen.findByRole('button',{name:'重命名 保存的创作'});rename.focus();fireEvent.click(rename);
    const dialog=screen.getByRole('dialog'),input=within(dialog).getByRole('textbox');expect(input).toHaveFocus();
    fireEvent.keyDown(input,{key:'Tab',shiftKey:true});expect(within(dialog).getByRole('button',{name:'保存'})).toHaveFocus();
    fireEvent.keyDown(dialog,{key:'Escape'});expect(screen.queryByRole('dialog')).not.toBeInTheDocument();expect(rename).toHaveFocus();
    fireEvent.click(rename);fireEvent.change(screen.getByLabelText('创作名称'),{target:{value:' 新名称 '}});
    fireEvent.click(screen.getByRole('button',{name:'保存'}));
    await waitFor(()=>expect(creationHistoryApi.metadata).toHaveBeenCalledWith(id,{title:'新名称'}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
  it('复制需要确认，失败重试保持幂等键',async()=>{
    vi.spyOn(window,'confirm').mockReturnValue(true);
    vi.mocked(creationHistoryApi.copy).mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce({id:'copy'} as any);
    open();fireEvent.click(await screen.findByRole('button',{name:'复制创作 保存的创作'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('连接中断');
    const key=vi.mocked(creationHistoryApi.copy).mock.calls[0][1];
    fireEvent.click(screen.getByRole('button',{name:'复制创作 保存的创作'}));
    expect(await screen.findByRole('heading',{name:'已打开创作'})).toBeInTheDocument();
    expect(creationHistoryApi.copy).toHaveBeenLastCalledWith(id,key);
  });
  it('归档不删除记录，复刻准备可继续和独立刷新',async()=>{
    vi.spyOn(window,'confirm').mockReturnValue(true);open();
    fireEvent.click(await screen.findByRole('button',{name:'归档 保存的创作'}));
    await waitFor(()=>expect(creationHistoryApi.metadata).toHaveBeenCalledWith(id,{archived:true}));
    fireEvent.click(screen.getByRole('tab',{name:'复刻准备'}));
    expect(await screen.findByText('保存的复刻资料')).toBeInTheDocument();
    expect(screen.getByRole('link',{name:'继续准备'})).toHaveAttribute('href','/recreation/sessions/prep');
    fireEvent.click(screen.getByRole('button',{name:'刷新记录'}));
    await waitFor(()=>expect(creationHistoryApi.preparations).toHaveBeenCalledTimes(2));
  });
  it('读取失败显示错误，并允许重新加载',async()=>{
    vi.mocked(creationHistoryApi.list).mockRejectedValueOnce(new Error('网络异常'));open();
    expect(await screen.findByRole('alert')).toHaveTextContent('网络异常');
    fireEvent.click(screen.getByRole('button',{name:'重试'}));expect(await screen.findByText(id)).toBeInTheDocument();
  });
  it('取消删除时保留记录，确认后刷新列表',async()=>{
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.mocked(creationHistoryApi.remove).mockImplementation(async()=>{
      vi.mocked(creationHistoryApi.list).mockResolvedValue(page([]));
      return {id};
    });
    open();const button=await screen.findByRole('button',{name:'删除创作 保存的创作'});
    fireEvent.click(button);expect(creationHistoryApi.remove).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('原始素材和已生成的视频会保留'));
    expect(await screen.findByText('暂无符合条件的创作记录')).toBeInTheDocument();
    expect(creationHistoryApi.remove).toHaveBeenCalledExactlyOnceWith(id);
  });
  it('有关联任务在运行时不能删除',async()=>{
    vi.mocked(creationHistoryApi.list).mockResolvedValue(page([{...record,hasActiveTasks:true}]));
    open();const button=await screen.findByRole('button',{name:'删除创作 保存的创作'});
    expect(button).toBeDisabled();fireEvent.click(button);
    expect(creationHistoryApi.remove).not.toHaveBeenCalled();
  });
  it('删除后清除该创作的恢复及详情缓存，保留其他创作和用户的缓存',async()=>{
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const restored=['fission-batch','user','workspace','','video','restore'];
    const detail=['fission-batch','user','workspace',id,'','batch',id];
    const other=['fission-batch','user','workspace','other','','batch','other'];
    const foreign=['fission-batch','other-user','workspace',id];
    client.setQueryData(restored,{id});client.setQueryData(detail,{id});client.setQueryData(other,{id:'other'});client.setQueryData(foreign,{id});
    vi.spyOn(window,'confirm').mockReturnValue(true);vi.mocked(creationHistoryApi.remove).mockResolvedValue({id});
    open(client);fireEvent.click(await screen.findByRole('button',{name:'删除创作 保存的创作'}));
    await waitFor(()=>expect(client.getQueryData(restored)).toBeUndefined());
    expect(client.getQueryData(detail)).toBeUndefined();expect(client.getQueryData(other)).toEqual({id:'other'});expect(client.getQueryData(foreign)).toEqual({id});
  });
  it('删除末页唯一记录后回到上一页',async()=>{
    const earlier={...record,id:'earlier',name:'较早的创作'};
    let deleted=false;
    vi.spyOn(window,'confirm').mockReturnValue(true);
    vi.mocked(creationHistoryApi.remove).mockImplementation(async()=>{deleted=true;return {id};});
    vi.mocked(creationHistoryApi.list).mockImplementation(async filters=>{
      const current=filters?.page??1;
      if(deleted)return {...page(current===1?[earlier]:[]),total:1};
      const result=page(current===1?[earlier]:[record]);
      return {...result,total:21,pageInfo:{...result.pageInfo,page:current,totalPages:2,hasNextPage:current===1,hasPreviousPage:current===2}};
    });
    open();await screen.findByText(earlier.name);fireEvent.click(screen.getByRole('button',{name:'下一页'}));
    fireEvent.click(await screen.findByRole('button',{name:'删除创作 保存的创作'}));
    expect(await screen.findByText('共 1 条 · 第 1 / 1 页')).toBeInTheDocument();
    expect(screen.getByText(earlier.name)).toBeInTheDocument();
  });
});
