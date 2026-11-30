import { render,screen,fireEvent,waitFor } from '@testing-library/react';
import { beforeEach,afterEach,describe,it,expect,vi } from 'vitest';
import { OutputCandidateDiagnostics } from './OutputCandidateDiagnostics';
import { setRequestIdentity } from '../../services/request-identity';
const {list,preview}=vi.hoisted(()=>({list:vi.fn(),preview:vi.fn()}));
vi.mock('../../services/output-candidate-diagnostics-api',()=>({outputCandidateDiagnosticsApi:{list,preview}}));
const fixture={items:[{id:'candidate',taskId:'task',variantIndex:1,decision:'insufficient',createdAt:'2026-11-27T01:00:00Z',published:false,canPreview:true,taskStatus:'failed'}],total:1,pageInfo:{page:1,hasNextPage:false,hasPreviousPage:false}};
beforeEach(()=>{vi.clearAllMocks();setRequestIdentity(undefined);list.mockResolvedValue(fixture);preview.mockResolvedValue(new Blob(['video'],{type:'video/mp4'}));Object.defineProperty(URL,'createObjectURL',{configurable:true,value:vi.fn(()=> 'blob:fixture')});Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:vi.fn()});});
afterEach(()=>{setRequestIdentity(undefined);});
describe('私有候选预览',()=>{
  it('明确显示未达标且查看不会出现发布或重新生成操作',async()=>{
    const {unmount}=render(<OutputCandidateDiagnostics/>);await screen.findByText('未达标');expect(preview).not.toHaveBeenCalled();expect(screen.queryByText('发布')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'预览候选第1版'}));await screen.findByLabelText('私有候选视频');expect(preview).toHaveBeenCalledWith('candidate',undefined);
    fireEvent.click(screen.getByRole('button',{name:'关闭候选预览'}));expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fixture');expect(screen.queryByLabelText('私有候选视频')).not.toBeInTheDocument();unmount();
  });
  it('身份变化不显示迟到的预览，也不创建对象URL',async()=>{
    let resolve!:(blob:Blob)=>void;preview.mockReturnValue(new Promise(r=>{resolve=r;}));setRequestIdentity({userId:'u',workspaceId:'a'});render(<OutputCandidateDiagnostics/>);await screen.findByText('未达标');
    fireEvent.click(screen.getByRole('button',{name:'预览候选第1版'}));setRequestIdentity({userId:'u',workspaceId:'b'});resolve(new Blob(['video']));await screen.findByRole('alert');expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
  it('卸载丢弃预览，切换列表清空旧候选，错误不保留旧数据',async()=>{
    let resolve!:(blob:Blob)=>void;preview.mockReturnValue(new Promise(r=>{resolve=r;}));const {unmount}=render(<OutputCandidateDiagnostics/>);await screen.findByText('未达标');fireEvent.click(screen.getByRole('button',{name:'预览候选第1版'}));unmount();resolve(new Blob(['video']));await Promise.resolve();expect(URL.createObjectURL).not.toHaveBeenCalled();
    render(<OutputCandidateDiagnostics/>);await screen.findByText('未达标');list.mockRejectedValue(new Error('读取失败'));fireEvent.change(screen.getByLabelText('候选创建时间'),{target:{value:'7'}});await screen.findByRole('alert');expect(screen.queryByText('未达标')).not.toBeInTheDocument();expect(list).toHaveBeenLastCalledWith(1,7,undefined);
  });
  it('预览关闭和组件卸载释放本地URL',async()=>{
    const {unmount}=render(<OutputCandidateDiagnostics/>);await screen.findByText('未达标');fireEvent.click(screen.getByRole('button',{name:'预览候选第1版'}));await waitFor(()=>expect(URL.createObjectURL).toHaveBeenCalled());unmount();expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fixture');
  });
});
