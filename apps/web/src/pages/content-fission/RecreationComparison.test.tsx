import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveExport } from '../../services/fission-export';
import type { StoryboardDetail } from './FissionTasks';
import { RecreationComparison } from './RecreationComparison';

vi.mock('../../services/fission-export', () => ({ saveExport: vi.fn() }));
const plan: StoryboardDetail = { title: '白色水杯', creativeConcept: '桌边场景', adaptationNotes: 'SECRET_ADAPTATION', shots: [{ durationSeconds: 5, visual: '桌上白色水杯', voiceover: '500ml 容量', subtitle: '日常用杯', analysis: 'SECRET_ANALYSIS', videoPrompt: 'SECRET_PROMPT' }] };
const bundle = { variants: [plan, { ...plan, title: '厨房场景' }, { ...plan, title: '第三版', shots: [{ ...plan.shots![0], voiceover: '第三版的完整口播' }] }] };
const props = { bundle, notes: [], position: 0 };
const expand = () => fireEvent.click(screen.getByText('版本对照'));
describe('版本对照', () => {
  beforeEach(() => vi.clearAllMocks());
  it('默认折叠、只读，展开切换与导出均不请求 API', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      const view = render(<RecreationComparison {...props}/>);
      expect(view.container.querySelector('details')).not.toHaveAttribute('open');
      expand();
      expect(screen.getByRole('region', { name: '版本对照内容' })).toBeVisible();
      expect(screen.getByLabelText('对照基准版本')).toHaveValue('0');
      expect(screen.getByLabelText('对照比较版本')).toHaveValue('1');
      expect(within(screen.getByRole('region', { name: '完整口播对照' })).getByText('文本相同')).toBeVisible();
      fireEvent.change(screen.getByLabelText('对照比较版本'), { target: { value: '2' } });
      expect(within(screen.getByRole('region', { name: '完整口播对照' })).getByText('文本不同')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '导出本次对照' }));
      expect(saveExport).toHaveBeenCalledWith(expect.any(Blob), '版本对照_素材1_1与3.txt');
      expand(); expect(view.container.querySelector('details')).not.toHaveAttribute('open');
      expect(fetch).not.toHaveBeenCalled();
      expect(view.container.textContent).not.toContain('SECRET_');
    } finally { fetch.mockRestore(); }
  });
  it('基准改为比较版本时交换两列，比较版本不能选择基准本身', () => {
    render(<RecreationComparison {...props}/>); expand();
    expect(within(screen.getByLabelText('对照比较版本')).getByRole('option', { name: '第 1 版' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('对照基准版本'), { target: { value: '1' } });
    expect(screen.getByLabelText('对照比较版本')).toHaveValue('0');
    expect(screen.getByLabelText('对照基准版本')).toHaveValue('1');
  });
  it('一次核对全部版本，按字段列出相同组，不因标题不同而忽略口播相同', () => {
    render(<RecreationComparison {...props}/>); expand();
    const review = screen.getByRole('region', { name: '全版本脚本核对' });
    expect(review).toHaveTextContent('3 版 · 3 组文本相同 · 0 版待补齐');
    expect(within(review).getByText('完整口播文本相同')).toBeVisible();
    expect(within(review).getAllByText('第 1、2、3 版')).toHaveLength(2);
    expect(within(review).getAllByText('核对字段已填写')).toHaveLength(3);
    expect(review.textContent).not.toContain('SECRET_');
  });
  it('从相同组直接定位非相邻版本，焦点转到对应字段，不请求 API', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      render(<RecreationComparison {...props}/>); expand();
      fireEvent.click(screen.getByRole('button', { name: '对照第 1、3 版完整画面' }));
      expect(screen.getByLabelText('对照基准版本')).toHaveValue('0');
      expect(screen.getByLabelText('对照比较版本')).toHaveValue('2');
      expect(screen.getByRole('region', { name: '完整画面对照' })).toHaveFocus();
      expect(within(screen.getByRole('region', { name: '完整口播对照' })).getByText('文本不同')).toBeVisible();
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it('脚本保存、数量变化后重新核对，不保留旧相同组或缺失状态', () => {
    const view = render(<RecreationComparison {...props} bundle={{ variants: [plan, plan, {}] }}/>); expand();
    const review = screen.getByRole('region', { name: '全版本脚本核对' });
    expect(review).toHaveTextContent('3 版 · 3 组文本相同 · 1 版待补齐');
    expect(review).toHaveTextContent('待补齐：完整口播、完整画面、字幕、镜头时长');
    view.rerender(<RecreationComparison {...props} bundle={{ variants: [plan, { shots: [{ durationSeconds: 3, visual: '新画面', voiceover: '新口播', subtitle: '新字幕' }] }] }}/>);
    expect(review).toHaveTextContent('2 版 · 0 组文本相同 · 0 版待补齐');
    expect(within(review).queryByRole('list', { name: '文本相同组' })).not.toBeInTheDocument();
    expect(review).toHaveTextContent('未发现完整字段的文本相同组');
  });
  it('核对清单导出所有版本及当前状态，策略读取已有脚本快照', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      render(<RecreationComparison {...props} scriptPolicy={{ version: 1, variants: ['opening', 'expression', 'scene'] }} notes={['脚本有未保存修改 · 对照为已有版本', '任务状态待同步']}/>); expand();
      fireEvent.click(screen.getByRole('button', { name: '导出核对清单' }));
      expect(saveExport).toHaveBeenCalledWith(expect.any(Blob), '脚本核对_素材1.txt');
      const blob = vi.mocked(saveExport).mock.calls[0][0];
      const content = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsText(blob); });
      expect(content).toContain('第 3 版 · 脚本策略：场景变化');
      expect(content).toContain('第 1 版 · 脚本策略：开头变化');
      expect(content).toContain('完整口播文本相同：第 1、2 版');
      expect(content).toContain('对照为已有版本'); expect(content).toContain('任务状态待同步');
      expect(content).not.toContain('SECRET_'); expect(content).not.toContain(plan.shots![0].voiceover);
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it('版本缩减时修正选择，不崩溃或比较自身；不足两版不显示', () => {
    const view = render(<RecreationComparison {...props}/>); expand();
    fireEvent.change(screen.getByLabelText('对照基准版本'), { target: { value: '2' } });
    view.rerender(<RecreationComparison {...props} bundle={{ variants: [plan, plan] }}/>);
    expect(screen.getByLabelText('对照基准版本')).toHaveValue('1');
    expect(screen.getByLabelText('对照比较版本')).toHaveValue('0');
    view.rerender(<RecreationComparison {...props} bundle={plan}/>); expect(view.container).toBeEmptyDOMElement();
    view.rerender(<RecreationComparison {...props} bundle={{ variants: [] }}/>); expect(view.container).toBeEmptyDOMElement();
  });
  it('展示生成时策略与待核对状态，旧脚本默认结构借鉴', async () => {
    const notes = ['版本策略已变化，需重新创作并确认脚本', '任务状态待同步'];
    const view = render(<RecreationComparison {...props} scriptPolicy={{ version: 1, variants: ['opening', 'expression', 'scene'] }} notes={notes}/>); expand();
    expect(screen.getByText('脚本策略：开头变化')).toBeVisible();
    expect(screen.getByText('脚本策略：表达变化')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(notes.join('；'));
    fireEvent.click(screen.getByRole('button', { name: '导出本次对照' }));
    const blob = vi.mocked(saveExport).mock.calls[0][0];
    const content = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsText(blob); });
    expect(content).toContain('脚本策略：开头变化'); expect(content).toContain('任务状态待同步'); expect(content).not.toContain('SECRET_');
    view.rerender(<RecreationComparison {...props}/>);
    expect(screen.getAllByText('脚本策略：结构借鉴')).toHaveLength(2);
  });
  it('支持长文本、安全渲染 HTML 文本及缺失字段，不截断口播', () => {
    const long = '完整口播'.repeat(200);
    const view = render(<RecreationComparison {...props} bundle={{ variants: [{ ...plan, title: '<img src=x onerror=alert(1)>', shots: [{ voiceover: long }, {}] }, { shots: [] }] }}/>); expand();
    expect(screen.getAllByText(long)).toHaveLength(2);
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(view.container.querySelector('img')).toBeNull();
    expect(within(screen.getByRole('region', { name: '完整口播对照' })).getByText('待补齐')).toBeVisible();
  });
});
