import { render,screen,fireEvent,waitFor } from '@testing-library/react';
import { beforeEach,describe,it,expect,vi } from 'vitest';
import { NativeVideoDiagnosticsPanel } from './NativeVideoDiagnosticsPanel';
import { setRequestIdentity } from '../../services/request-identity';
const {nativeVideo}=vi.hoisted(()=>({nativeVideo:vi.fn()}));
vi.mock('../../services/reference-quality-settings-api',()=>({referenceQualitySettingsApi:{nativeVideo}}));
const fixture={version:1,generatedAt:'2026-11-28T10:00:00Z',workspaceId:'workspace-a',status:'not-configured',enabled:false,revision:0,validUntil:null,
  protocol:'dashscope-video-url-v1',evidenceRecorded:false,evidenceAuthenticityVerified:false,continuousMotionVerified:false,automaticEnrollment:false,writeAvailable:false,
  limits:{proxyFps:8,sampleFps:2,maxClipSeconds:60,maxClipBytes:8388608}};
beforeEach(()=>{vi.clearAllMocks();setRequestIdentity(undefined);nativeVideo.mockResolvedValue(fixture);});
describe('工作空间原生视频只读诊断',()=>{
  it('未配置只读且不自动登记，帧率和窗口上限独立显示',async()=>{
    render(<NativeVideoDiagnosticsPanel/>);await screen.findByText('未配置');expect(nativeVideo).toHaveBeenCalledWith(undefined);
    expect(screen.getByText('60秒 / 8MiB')).toBeInTheDocument();expect(screen.getByText('8帧/秒')).toBeInTheDocument();expect(screen.getByText('2帧/秒')).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByText('未开放')).toBeInTheDocument();expect(screen.getByText('关闭')).toBeInTheDocument();
  });
  it.each([
    ['disabled','已停用'],['organization-inactive','企业非活动状态'],['expired','授权已过期'],['enterprise-disabled','企业 AI 已停用'],
    ['source-unavailable','模型来源不可用'],['source-changed','模型来源版本已变化'],['enterprise-changed','企业配置版本已变化'],['binding-changed','用途绑定已变化'],
  ])('解释 %s 状态，不把失效状态显示为可用',async(status,label)=>{
    nativeVideo.mockResolvedValue({...fixture,status,revision:4});render(<NativeVideoDiagnosticsPanel/>);await screen.findByText(label);
    expect(screen.queryByText('授权有效（未验真）')).not.toBeInTheDocument();
  });
  it('授权有效不冒充声明验真或模型质量通过',async()=>{
    nativeVideo.mockResolvedValue({...fixture,status:'ready',enabled:true,evidenceRecorded:true,revision:3,validUntil:'2026-12-01T00:00:00Z'});
    render(<NativeVideoDiagnosticsPanel/>);await screen.findByText('授权有效（未验真）');expect(screen.getByText('已登记')).toBeInTheDocument();
    expect(screen.getByText('未验真')).toBeInTheDocument();expect(screen.getByText('未验证')).toBeInTheDocument();expect(screen.queryByText(/质量通过/)).not.toBeInTheDocument();
  });
  it('刷新失败清除旧状态，不留下过时的有效授权',async()=>{
    nativeVideo.mockResolvedValue({...fixture,status:'ready',enabled:true,evidenceRecorded:true,revision:1,validUntil:'2026-12-01T00:00:00Z'});render(<NativeVideoDiagnosticsPanel/>);await screen.findByText('授权有效（未验真）');
    nativeVideo.mockRejectedValue(new Error('无权读取当前工作空间'));fireEvent.click(screen.getByRole('button',{name:'刷新视频语义诊断'}));
    await screen.findByRole('alert');expect(screen.queryByText('授权有效（未验真）')).not.toBeInTheDocument();expect(screen.queryByText('60秒 / 8MiB')).not.toBeInTheDocument();
  });
  it('切换账号或工作空间后拒绝迟到的响应',async()=>{
    let resolve!:(value:typeof fixture)=>void;nativeVideo.mockReturnValue(new Promise(r=>{resolve=r;}));
    setRequestIdentity({userId:'user',workspaceId:'workspace-a'});render(<NativeVideoDiagnosticsPanel/>);await waitFor(()=>expect(nativeVideo).toHaveBeenCalledWith({userId:'user',workspaceId:'workspace-a'}));
    setRequestIdentity({userId:'user',workspaceId:'workspace-b'});resolve(fixture);await screen.findByRole('alert');expect(screen.queryByText('未配置')).not.toBeInTheDocument();
  });
  it.each([
    {version:2},{status:'invented'},{workspaceId:'workspace-b'},{evidenceAuthenticityVerified:true},{continuousMotionVerified:true},
    {automaticEnrollment:true},{writeAvailable:'true'},{revision:-1},{generatedAt:'invalid'},{validUntil:'invalid'},
    {limits:{...fixture.limits,sampleFps:8}},
    {status:'ready',enabled:false},
    {status:'ready',enabled:true,evidenceRecorded:true,revision:1,validUntil:'2026-11-27T00:00:00Z'},
  ])('拒绝不兼容或越界诊断 %j',async extra=>{
    setRequestIdentity({userId:'user',workspaceId:'workspace-a'});nativeVideo.mockResolvedValue({...fixture,...extra});render(<NativeVideoDiagnosticsPanel/>);
    await screen.findByRole('alert');expect(screen.queryByText('60秒 / 8MiB')).not.toBeInTheDocument();
  });
});
