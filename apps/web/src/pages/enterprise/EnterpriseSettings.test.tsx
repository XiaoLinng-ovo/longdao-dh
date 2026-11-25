import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { EnterpriseSettings } from './EnterpriseSettings';
import { enterpriseRequest } from '../../services/enterprise-api';
vi.mock('../../services/enterprise-api',()=>({enterpriseRequest:vi.fn()}));
const request=vi.mocked(enterpriseRequest);
const member={id:'member',userId:'next',displayName:'接任人',email:'next@example.test',role:'brand_operator',status:'active',accountStatus:'active'};
const saved=vi.fn().mockResolvedValue(undefined);
function show(){return render(<EnterpriseSettings enterprise={{id:'enterprise',name:'原企业',isBillingOwner:true}} members={[member,{...member,id:'blocked',email:'blocked@example.test',canUsePlatform:false}]} userId="founder" onSaved={saved}/>);}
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
  vi.mocked(window.confirm).mockReturnValue(true);request.mockRejectedValue(new Error('请先完成交接'));show();
  fireEvent.click(screen.getByRole('button',{name:'退出企业'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('请先完成交接');
  await waitFor(()=>expect(screen.getByRole('button',{name:'退出企业'})).toBeEnabled());
  expect(request).toHaveBeenCalledWith('enterprise/leave',{});
});
it('disables name and handover changes while leaving and restores them on failure',async()=>{
  let reject!:(cause:Error)=>void;
  request.mockImplementation(()=>new Promise((_resolve,fail)=>{reject=fail;}));
  vi.mocked(window.confirm).mockReturnValue(true);show();
  fireEvent.change(screen.getByLabelText('企业名称'),{target:{value:'尚未保存'}});
  fireEvent.click(screen.getByRole('button',{name:'退出企业'}));
  expect(screen.getByLabelText('企业名称')).toBeDisabled();
  expect(screen.getByLabelText('接任成员')).toBeDisabled();
  expect(screen.getByRole('button',{name:'保存名称'})).toBeDisabled();
  reject(new Error('需要先交接'));
  await screen.findByRole('alert');
  expect(screen.getByRole('button',{name:'保存名称'})).toBeEnabled();
});
