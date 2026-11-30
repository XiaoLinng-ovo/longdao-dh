import { render,screen,fireEvent,waitFor } from '@testing-library/react';
import { beforeEach,describe,it,expect,vi } from 'vitest';
import { ProductFactsPanel } from './ProductFactsPanel';
import { setRequestIdentity } from '../../services/request-identity';

const {list,save}=vi.hoisted(()=>({list:vi.fn(),save:vi.fn()}));
const {sourceList}=vi.hoisted(()=>({sourceList:vi.fn().mockResolvedValue({canEdit:true,sources:[]})}));
vi.mock('../../services/product-fact-sources-api',()=>({productFactSourcesApi:{list:sourceList}}));
vi.mock('../../services/product-facts-api',()=>({productFactsApi:{list,save}}));
const fact={id:'fact',skuKey:'white-500',attribute:'capacity',value:'500',unit:'ml',factText:'容量500ml',sourceKind:'catalog',sourceRef:'目录版本1',observedAt:'2026-11-01T00:00:00Z',validFrom:'2026-11-01T00:00:00Z',validUntil:null,dynamic:false,status:'verified',revision:3};
function props(){return {productId:'product',skuKey:'white-500',disabled:false,onSkuChange:vi.fn(),onDirtyChange:vi.fn(),onSaved:vi.fn()};}
beforeEach(()=>{vi.clearAllMocks();setRequestIdentity(undefined);list.mockResolvedValue({canEdit:true,records:[fact]});save.mockResolvedValue({id:'fact',revision:4});});
describe('商品事实与SKU',()=>{
  it('来源草稿与单条编辑共享离页保护，折叠来源不会丢弃草稿',async()=>{
    const p=props();render(<ProductFactsPanel {...p}/>);await screen.findByText('容量500ml');
    fireEvent.click(screen.getByText('授权目录与资料来源'));await screen.findByRole('button',{name:'新增来源授权'});fireEvent.click(screen.getByRole('button',{name:'新增来源授权'}));
    expect(screen.getByRole('button',{name:'添加事实'})).toBeDisabled();expect(screen.getByRole('button',{name:'编辑'})).toBeDisabled();expect(p.onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByText('授权目录与资料来源'));expect(p.onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByText('授权目录与资料来源'));fireEvent.click(screen.getByRole('button',{name:'取消来源编辑'}));expect(p.onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  it('只读权限和缺失权限不能显示可写状态',async()=>{
    list.mockResolvedValue({records:[fact],canEdit:false});render(<ProductFactsPanel {...props()}/>);await screen.findByText('容量500ml');
    expect(screen.queryByLabelText('适用SKU')).not.toBeInTheDocument();expect(screen.getByRole('button',{name:'编辑'})).toBeDisabled();expect(screen.getByRole('button',{name:'添加事实'})).toBeDisabled();expect(save).not.toHaveBeenCalled();
  });
  it('隐藏SKU选择，保留当前SKU筛选且执行中锁定编辑',async()=>{
    list.mockResolvedValue({canEdit:true,records:[fact,{...fact,id:'other',skuKey:'black-300',factText:'容量300ml'}]});
    const p=props(),view=render(<ProductFactsPanel {...p}/>);await screen.findByText('容量500ml');
    expect(screen.queryByText('容量300ml')).not.toBeInTheDocument();expect(screen.queryByLabelText('适用SKU')).not.toBeInTheDocument();expect(p.onSkuChange).not.toHaveBeenCalled();expect(save).not.toHaveBeenCalled();
    view.rerender(<ProductFactsPanel {...p} skuKey="black-300"/>);expect(screen.getByText('容量300ml')).toBeInTheDocument();expect(screen.queryByText('容量500ml')).not.toBeInTheDocument();
    view.rerender(<ProductFactsPanel {...p} disabled/>);expect(screen.getByRole('button',{name:'添加事实'})).toBeDisabled();expect(screen.getByRole('button',{name:'编辑'})).toBeDisabled();
  });
  it('保存保留来源与CAS版本，不触发模型请求',async()=>{
    const p=props();render(<ProductFactsPanel {...p}/>);await screen.findByText('容量500ml');fireEvent.click(screen.getByRole('button',{name:'编辑'}));
    fireEvent.change(screen.getByLabelText('来源凭据'),{target:{value:'授权目录版本2'}});fireEvent.click(screen.getByRole('button',{name:'保存事实'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith('product',expect.objectContaining({id:'fact',revision:3,sourceRef:'授权目录版本2',status:'verified'}),undefined));
    await screen.findByText('商品事实已保存');expect(p.onSaved).toHaveBeenCalledOnce();expect(p.onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  it('动态事实无截止时间不得保存，新增默认待核实',async()=>{
    list.mockResolvedValue({canEdit:true,records:[]});const p=props();render(<ProductFactsPanel {...p}/>);await screen.findByText('暂无适用事实记录');fireEvent.click(screen.getByRole('button',{name:'添加事实'}));
    expect(screen.getByLabelText('核实状态')).toHaveValue('candidate');
    for(const [label,value] of [['属性','price'],['属性值','29'],['事实原句','价格29元'],['来源凭据','商家授权资料']])fireEvent.change(screen.getByLabelText(label),{target:{value}});
    fireEvent.click(screen.getByLabelText('动态事实'));fireEvent.click(screen.getByRole('button',{name:'保存事实'}));
    expect(screen.getByRole('alert')).toHaveTextContent('截止时间');expect(save).not.toHaveBeenCalled();expect(p.onDirtyChange).toHaveBeenLastCalledWith(true);
  });
  it('读取后切换企业不能将旧记录写入新企业',async()=>{
    setRequestIdentity({userId:'user',workspaceId:'first'});render(<ProductFactsPanel {...props()}/>);await screen.findByText('容量500ml');fireEvent.click(screen.getByRole('button',{name:'编辑'}));
    setRequestIdentity({userId:'user',workspaceId:'second'});fireEvent.click(screen.getByRole('button',{name:'保存事实'}));
    await screen.findByRole('alert');expect(screen.getByRole('alert')).toHaveTextContent('企业已变化');expect(save).not.toHaveBeenCalled();setRequestIdentity(undefined);
  });
  it('失败显示错误并保留原版本，取消后解除脏状态',async()=>{
    save.mockRejectedValue(new Error('商品事实版本已变化，请刷新'));const p=props();render(<ProductFactsPanel {...p}/>);await screen.findByText('容量500ml');fireEvent.click(screen.getByRole('button',{name:'编辑'}));fireEvent.click(screen.getByRole('button',{name:'保存事实'}));
    await screen.findByRole('alert');expect(screen.getByRole('alert')).toHaveTextContent('版本已变化');expect(screen.getByLabelText('来源凭据')).toHaveValue('目录版本1');
    fireEvent.click(screen.getByRole('button',{name:'取消'}));expect(p.onDirtyChange).toHaveBeenLastCalledWith(false);expect(p.onSaved).not.toHaveBeenCalled();
  });
});
