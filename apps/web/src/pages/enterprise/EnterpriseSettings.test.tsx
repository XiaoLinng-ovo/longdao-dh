import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { EnterpriseSettings } from './EnterpriseSettings';
import { enterpriseRequest } from '../../services/enterprise-api';
vi.mock('../../services/enterprise-api',()=>({enterpriseRequest:vi.fn()}));
const request=vi.mocked(enterpriseRequest);
const member={id:'member',userId:'next',displayName:'接任人',email:'next@example.test',role:'brand_operator',status:'active',accountStatus:'active'};
const saved=vi.fn().mockResolvedValue(undefined);
function show(){
  const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
  return render(<QueryClientProvider client={client}><EnterpriseSettings enterprise={{id:'enterprise',name:'原企业',isBillingOwner:true}} members={[member,{...member,id:'blocked',email:'blocked@example.test',canUsePlatform:false}]} userId="founder" onSaved={saved}/></QueryClientProvider>);
}
const originalShowModal=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal');
const originalClose=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'close');
beforeAll(()=>{
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.setAttribute('open','');}});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.removeAttribute('open');}});
});
afterAll(()=>{
  if(originalShowModal)Object.defineProperty(HTMLDialogElement.prototype,'showModal',originalShowModal);else Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal');
  if(originalClose)Object.defineProperty(HTMLDialogElement.prototype,'close',originalClose);else Reflect.deleteProperty(HTMLDialogElement.prototype,'close');
});
async function confirmLeave(){
  fireEvent.click(screen.getByRole('button',{name:'退出企业'}));
  const dialog=within(screen.getByRole('dialog',{name:'退出企业'}));
  const confirm=await dialog.findByRole('button',{name:'确认退出企业'});
  await waitFor(()=>expect(confirm).toBeEnabled());
  await act(async()=>{fireEvent.click(confirm);});
  return dialog;
}
beforeEach(()=>{vi.clearAllMocks();vi.spyOn(window,'confirm').mockReturnValue(false);});
it('saves enterprise name and invalidates metadata',async()=>{
  request.mockResolvedValue({saved:true});show();
  expect(screen.getByRole('button',{name:'保存名称'})).toBeDisabled();
  fireEvent.change(screen.getByLabelText('企业名称'),{target:{value:'新企业'}});
  fireEvent.click(screen.getByRole('button',{name:'保存名称'}));
  await screen.findByRole('status');
  expect(request).toHaveBeenCalledWith('enterprise',{name:'新企业'},'PATCH');expect(saved).toHaveBeenCalledOnce();
});
it('filters unavailable successors and requires explicit handover confirmation',()=>{
  show();expect(screen.queryByRole('option',{name:/blocked/})).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('接任成员'),{target:{value:'member'}});
  fireEvent.click(screen.getByRole('button',{name:'确认交接'}));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('订阅负责人'));expect(request).not.toHaveBeenCalled();
});
it('shows server protection errors without leaving the enterprise',async()=>{
  request.mockResolvedValueOnce({blockers:[],tasks:{queued:0,running:0},platformIdentity:false}).mockRejectedValueOnce(new Error('请先完成交接'));show();
  const dialog=await confirmLeave();
  expect((await dialog.findAllByRole('alert'))[0]).toHaveTextContent('请先完成交接');
  await waitFor(()=>expect(screen.getByRole('button',{name:'退出企业'})).toBeEnabled());
  expect(request).toHaveBeenCalledWith('enterprise/leave',{});
  expect(screen.getByRole('dialog',{name:'退出企业'})).toBeInTheDocument();
});
it('disables name and handover changes while leaving and restores them on failure',async()=>{
  let reject!:(cause:Error)=>void;
  request.mockResolvedValueOnce({blockers:[],tasks:{queued:0,running:0},platformIdentity:false})
    .mockImplementationOnce(()=>new Promise((_resolve,fail)=>{reject=fail;}));
  show();
  fireEvent.change(screen.getByLabelText('企业名称'),{target:{value:'尚未保存'}});
  const dialog=await confirmLeave();
  expect(screen.getByLabelText('企业名称')).toBeDisabled();
  expect(screen.getByLabelText('接任成员')).toBeDisabled();
  expect(screen.getByRole('button',{name:'保存名称'})).toBeDisabled();
  await act(async()=>{reject(new Error('需要先交接'));});
  await dialog.findAllByRole('alert');
  expect(screen.getByRole('button',{name:'保存名称'})).toBeEnabled();
});
