import { render,screen,fireEvent,waitFor } from '@testing-library/react';
import { beforeEach,describe,it,expect,vi } from 'vitest';
import { ReferenceQualitySettingsPanel } from './ReferenceQualitySettingsPanel';
import { setRequestIdentity } from '../../services/request-identity';
const {get,save}=vi.hoisted(()=>({get:vi.fn(),save:vi.fn()}));
vi.mock('../../services/reference-quality-settings-api',()=>({referenceQualitySettingsApi:{get,save}}));
vi.mock('./QualityDiagnosticsPanel',()=>({QualityDiagnosticsPanel:()=>null}));
vi.mock('./OutputCandidateDiagnostics',()=>({OutputCandidateDiagnostics:()=>null}));
vi.mock('./NativeVideoDiagnosticsPanel',()=>({NativeVideoDiagnosticsPanel:()=>null}));
const initial={canEdit:true,qualityPolicyVersion:1,rollout:{enabled:false,percentage:0,revision:3},limits:{referenceMaxSeconds:600,sourceMaxBytes:262144000,outputTargetMaxSeconds:180,maxLocalAudioRepairs:8,automaticVideoRegenerations:0}};
beforeEach(()=>{vi.clearAllMocks();setRequestIdentity(undefined);get.mockResolvedValue(initial);save.mockResolvedValue({enabled:true,percentage:10,revision:4});});
describe('当前企业质量灰度',()=>{
  it('身份切换后丢弃迟到的旧企业设置',async()=>{
    let resolve!:(value:typeof initial)=>void;get.mockReturnValue(new Promise(r=>{resolve=r;}));setRequestIdentity({userId:'user',workspaceId:'a'});render(<ReferenceQualitySettingsPanel/>);await waitFor(()=>expect(get).toHaveBeenCalled());setRequestIdentity({userId:'user',workspaceId:'b'});resolve(initial);await screen.findByRole('alert');expect(screen.queryByText('600秒 / 250MiB')).not.toBeInTheDocument();setRequestIdentity(undefined);
  });
  it('加载和编辑不自动启用，显式保存携带CAS且不修改历史任务',async()=>{
    render(<ReferenceQualitySettingsPanel/>);await screen.findByText('600秒 / 250MiB');expect(save).not.toHaveBeenCalled();expect(screen.getByLabelText('当前企业启用新质量链路')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('当前企业启用新质量链路'));fireEvent.change(screen.getByLabelText('新任务灰度比例（%）'),{target:{value:'10'}});expect(save).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'保存质量策略'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith({enabled:true,percentage:10,revision:3},undefined));await screen.findByText('当前企业质量策略已保存');expect(screen.getByText('4')).toBeInTheDocument();
  });
  it('普通角色只读，失败保留草稿并显示具体原因',async()=>{
    get.mockResolvedValue({...initial,canEdit:false});render(<ReferenceQualitySettingsPanel/>);await screen.findByText('600秒 / 250MiB');expect(screen.getByLabelText('当前企业启用新质量链路')).toBeDisabled();expect(screen.queryByRole('button',{name:'保存质量策略'})).not.toBeInTheDocument();expect(save).not.toHaveBeenCalled();
  });
  it('冲突不虚报保存，刷新后读取新的配置版本',async()=>{
    save.mockRejectedValue(new Error('灰度配置已变化，请刷新后重试'));render(<ReferenceQualitySettingsPanel/>);await screen.findByText('600秒 / 250MiB');fireEvent.click(screen.getByLabelText('当前企业启用新质量链路'));fireEvent.click(screen.getByRole('button',{name:'保存质量策略'}));await screen.findByRole('alert');expect(screen.queryByText('当前企业质量策略已保存')).not.toBeInTheDocument();expect(screen.getByLabelText('当前企业启用新质量链路')).toBeChecked();
    get.mockResolvedValue({...initial,rollout:{enabled:false,percentage:2,revision:5}});fireEvent.click(screen.getByRole('button',{name:'刷新质量策略'}));await screen.findByText('5');expect(screen.getByLabelText('当前企业启用新质量链路')).not.toBeChecked();
  });
  it('切换账号或企业后阻止旧配置保存',async()=>{
    setRequestIdentity({userId:'user',workspaceId:'a'});render(<ReferenceQualitySettingsPanel/>);await screen.findByText('600秒 / 250MiB');fireEvent.click(screen.getByLabelText('当前企业启用新质量链路'));setRequestIdentity({userId:'user',workspaceId:'b'});fireEvent.click(screen.getByRole('button',{name:'保存质量策略'}));await screen.findByRole('alert');expect(save).not.toHaveBeenCalled();setRequestIdentity(undefined);
  });
});
