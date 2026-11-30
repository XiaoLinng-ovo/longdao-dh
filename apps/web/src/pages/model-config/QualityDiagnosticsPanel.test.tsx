import { render,screen,fireEvent,waitFor } from '@testing-library/react';
import { beforeEach,describe,it,expect,vi } from 'vitest';
import { QualityDiagnosticsPanel } from './QualityDiagnosticsPanel';
import { setRequestIdentity } from '../../services/request-identity';
const {diagnostics}=vi.hoisted(()=>({diagnostics:vi.fn()}));
vi.mock('../../services/reference-quality-settings-api',()=>({referenceQualitySettingsApi:{diagnostics}}));
const fixture={days:30,generatedAt:'2026-11-26T10:00:00Z',cohortTasks:8,tasksWithoutReports:3,taskStates:[{status:'failed',count:2}],quality:[{stage:'reference',decision:'insufficient',count:2}],unresolved:[{kind:'creative',count:1}],recordedCosts:[{currency:'USD',amount:'0.03',receipts:1},{currency:'CNY',amount:'2',receipts:2}],requestsWithoutCost:4,inheritedReceipts:2,costScope:'creative-and-output-review-only',completePipelineCost:false,automaticVideoRegenerations:0};
beforeEach(()=>{vi.clearAllMocks();setRequestIdentity(undefined);diagnostics.mockResolvedValue(fixture);});
describe('企业质量诊断',()=>{
  it('视觉模型回执纳入费用范围但不冒充全链路费用',async()=>{
    diagnostics.mockResolvedValue({...fixture,costScope:'creative-output-and-reference-model-review-only',unresolved:[{kind:'reference-model',count:1}]});
    render(<QualityDiagnosticsPanel/>);await screen.findByText('画面理解与叙事融合：1');expect(screen.getByText('创作、成片、文字复核/检索及画面理解；非全链路总费用')).toBeInTheDocument();
  });
  it('原声未知识别有独立标签但不改变费用范围',async()=>{
    diagnostics.mockResolvedValue({...fixture,costScope:'creative-output-and-reference-review-only',unresolved:[{kind:'native-speech',count:1}]});
    render(<QualityDiagnosticsPanel/>);await screen.findByText('原声识别复查：1');expect(screen.getByText('创作、成片及文字复核/检索；非全链路总费用')).toBeInTheDocument();
  });
  it('新诊断包含文字复核与检索但仍标明非全链路成本',async()=>{
    diagnostics.mockResolvedValue({...fixture,costScope:'creative-output-and-reference-review-only',unresolved:[{kind:'reference-review',count:2}]});
    render(<QualityDiagnosticsPanel/>);await screen.findByText('创作、成片及文字复核/检索；非全链路总费用');expect(screen.getByText('文字复核与检索：2')).toBeInTheDocument();
  });
  it('显示质量缺口和分币种凭据，不虚构总费用或通过率',async()=>{
    render(<QualityDiagnosticsPanel/>);await screen.findByText('创作与成片复核；非全链路总费用');
    expect(diagnostics).toHaveBeenCalledWith(30,undefined);expect(screen.getByText('未达标')).toBeInTheDocument();expect(screen.getByText('USD 0.03（1条凭据）')).toBeInTheDocument();expect(screen.getByText('CNY 2（2条凭据）')).toBeInTheDocument();expect(screen.getByText('创作：1')).toBeInTheDocument();expect(screen.queryByText(/通过率/)).not.toBeInTheDocument();
  });
  it('切换统计窗口重新读取，错误时不保留旧窗口统计',async()=>{
    render(<QualityDiagnosticsPanel/>);await screen.findByText('未达标');diagnostics.mockRejectedValue(new Error('诊断读取失败'));
    fireEvent.change(screen.getByLabelText('任务创建时间'),{target:{value:'7'}});await screen.findByRole('alert');expect(diagnostics).toHaveBeenLastCalledWith(7,undefined);expect(screen.queryByText('未达标')).not.toBeInTheDocument();
  });
  it('切换企业后不显示迟到的原企业响应',async()=>{
    let resolve!:(value:typeof fixture)=>void;diagnostics.mockReturnValue(new Promise(r=>{resolve=r;}));setRequestIdentity({userId:'u',workspaceId:'a'});render(<QualityDiagnosticsPanel/>);
    await waitFor(()=>expect(diagnostics).toHaveBeenCalled());setRequestIdentity({userId:'u',workspaceId:'b'});resolve(fixture);await screen.findByRole('alert');expect(screen.queryByText('未达标')).not.toBeInTheDocument();setRequestIdentity(undefined);
  });
});
