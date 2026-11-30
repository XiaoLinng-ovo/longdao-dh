import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {ProductFactSources} from './ProductFactSources';
import {setRequestIdentity} from '../../services/request-identity';
const {list,save,ingest}=vi.hoisted(()=>({list:vi.fn(),save:vi.fn(),ingest:vi.fn()}));
vi.mock('../../services/product-fact-sources-api',()=>({productFactSourcesApi:{list,save,ingest}}));
const source={id:'source',sourceKind:'catalog',sourceRef:'Approved catalog',allowedSkuKeys:['white-500'],allowedAttributes:['capacity'],expiresAt:new Date(Date.now()+86400000).toISOString(),status:'active',revision:3,sequence:7};
const response={id:'receipt',sourceId:'source',sourceRevision:3,sequence:8,imported:[{factKey:'capacity',id:'fact',revision:1}],revoked:[],reused:false};
const batch={requestKey:'00000000-0000-4000-8000-000000000001',expectedSourceRevision:3,expectedSequence:7,documentRef:'catalog/8',declaredDocumentSha256:'a'.repeat(64),observedAt:new Date().toISOString(),facts:[{factKey:'capacity'}],revokeKeys:[]};
const props=()=>({productId:'product',skuKey:'white-500',disabled:false,onDirtyChange:vi.fn(),onSaved:vi.fn()});
const file=(body:unknown)=>{const text=JSON.stringify(body),result=new File([text],'catalog.json',{type:'application/json'});Object.defineProperty(result,'text',{value:async()=>text});return result;};
beforeEach(()=>{vi.clearAllMocks();setRequestIdentity(undefined);list.mockResolvedValue({sources:[source],canEdit:true});save.mockResolvedValue({source});ingest.mockResolvedValue(response);});
afterEach(()=>{vi.restoreAllMocks();setRequestIdentity(undefined);});
describe('authorized catalog source management',()=>{
  it('requires explicit administrator permission and does not allow expired sources to import',async()=>{
    list.mockResolvedValue({sources:[{...source,expiresAt:'2020-01-01T00:00:00Z'}],canEdit:false});render(<ProductFactSources {...props()}/>);await screen.findByText('已过期');
    expect(screen.getByRole('button',{name:'新增来源授权'})).toBeDisabled();expect(screen.getByRole('button',{name:'编辑授权'})).toBeDisabled();expect(screen.getByRole('button',{name:'导入目录'})).toBeDisabled();expect(save).not.toHaveBeenCalled();expect(ingest).not.toHaveBeenCalled();
  });
  it('adds a scoped authorization without enabling common SKU or changing upstream facts implicitly',async()=>{
    const p=props();render(<ProductFactSources {...p}/>);await screen.findByText('有效');fireEvent.click(screen.getByRole('button',{name:'新增来源授权'}));
    fireEvent.change(screen.getByLabelText('来源授权凭据'),{target:{value:'Authorized evidence'}});fireEvent.change(screen.getByLabelText('授权属性'),{target:{value:'capacity\nweight'}});
    expect(screen.getByLabelText('包含商品通用事实')).not.toBeChecked();fireEvent.click(screen.getByRole('button',{name:'保存来源授权'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith('product',expect.objectContaining({revision:0,sourceRef:'Authorized evidence',allowedSkuKeys:['white-500'],allowedAttributes:['capacity','weight']}),undefined));
    expect(ingest).not.toHaveBeenCalled();await waitFor(()=>expect(p.onSaved).toHaveBeenCalledOnce());expect(p.onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  it('requires confirmation before changing or revoking an existing source grant',async()=>{
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);render(<ProductFactSources {...props()}/>);await screen.findByText('有效');fireEvent.click(screen.getByRole('button',{name:'编辑授权'}));fireEvent.click(screen.getByLabelText('允许来源同步'));fireEvent.click(screen.getByRole('button',{name:'保存来源授权'}));
    expect(confirm).toHaveBeenCalled();expect(save).not.toHaveBeenCalled();confirm.mockReturnValue(true);fireEvent.click(screen.getByRole('button',{name:'保存来源授权'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith('product',expect.objectContaining({revision:3,status:'revoked'}),undefined));
  });
  it('retains the same frozen import after a lost response and prevents duplicate clicks',async()=>{
    const p=props();ingest.mockRejectedValueOnce(new Error('请求超时，保存结果尚未确认'));render(<ProductFactSources {...p}/>);await screen.findByText('有效');fireEvent.click(screen.getByRole('button',{name:'导入目录'}));
    fireEvent.change(screen.getByLabelText('来源同步文件'),{target:{files:[file(batch)]}});await screen.findByRole('button',{name:'确认同步目录'});fireEvent.click(screen.getByRole('button',{name:'确认同步目录'}));
    await screen.findByRole('alert');expect(p.onDirtyChange).toHaveBeenLastCalledWith(true);
    let release!:(value:unknown)=>void;ingest.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    fireEvent.click(screen.getByRole('button',{name:'确认同步目录'}));fireEvent.click(screen.getByRole('button',{name:'同步中'}));expect(ingest).toHaveBeenCalledTimes(2);
    expect(ingest.mock.calls[0][2]).toEqual(batch);expect(ingest.mock.calls[1][2]).toEqual(batch);release({...response,reused:true});
    await screen.findByText(/已取回原同步回执/);expect(p.onSaved).toHaveBeenCalledOnce();expect(p.onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  it('rejects oversized and invalid file payloads without an API write',async()=>{
    render(<ProductFactSources {...props()}/>);await screen.findByText('有效');fireEvent.click(screen.getByRole('button',{name:'导入目录'}));
    fireEvent.change(screen.getByLabelText('来源同步文件'),{target:{files:[file({facts:[]})]}});await screen.findByRole('alert');expect(screen.getByRole('alert')).toHaveTextContent('缺少');
    const oversized=file(batch);Object.defineProperty(oversized,'size',{value:300000});fireEvent.change(screen.getByLabelText('来源同步文件'),{target:{files:[oversized]}});await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('256KB'));expect(ingest).not.toHaveBeenCalled();
  });
  it('does not submit an old enterprise draft after the session changes',async()=>{
    setRequestIdentity({userId:'u',workspaceId:'first'});render(<ProductFactSources {...props()}/>);await screen.findByText('有效');fireEvent.click(screen.getByRole('button',{name:'新增来源授权'}));
    fireEvent.change(screen.getByLabelText('来源授权凭据'),{target:{value:'Old enterprise'}});fireEvent.change(screen.getByLabelText('授权属性'),{target:{value:'capacity'}});setRequestIdentity({userId:'u',workspaceId:'second'});
    fireEvent.click(screen.getByRole('button',{name:'保存来源授权'}));await screen.findByRole('alert');expect(screen.getByRole('alert')).toHaveTextContent('企业已变化');expect(save).not.toHaveBeenCalled();
  });
});
