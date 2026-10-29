import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FissionTasks } from './FissionTasks';
import { FissionConfig } from './FissionConfig';

const base = { aiOriginal: true, storyboard: true, targetCount: 2, storyboardDetail: { title: '已保存的脚本', shots: [] }, onCountChange: vi.fn(), onStoryboard: vi.fn() };

describe('分镜区裂变数量', () => {
  it('提供分镜编辑、保存和确认入口，保存后回传修改内容', () => {
    const onSave = vi.fn();
    const onConfirm = vi.fn();
    render(<FissionTasks {...base} storyboardDetail={{ title: '待确认脚本', shots: [{ durationSeconds: 5, visual: '原画面', voiceover: '原口播' }] }} onStoryboardSave={onSave} onStoryboardConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: '编辑脚本' }));
    fireEvent.change(screen.getByLabelText('画面'), { target: { value: '修改后的画面' } });
    fireEvent.click(screen.getByRole('button', { name: '保存脚本修改' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ shots: [expect.objectContaining({ visual: '修改后的画面' })] }));
    fireEvent.click(screen.getByRole('button', { name: '确认并保存分镜' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('各版本统一表展示分析、画面、口播、字幕和对应 Tips', () => {
    const variant = (i: number) => ({ title: `标题${i}`, logicSteps: [{ title: '钩子', description: '问题引入' }], productionTips: [{ category: '剪辑', title: `建议${i}`, detail: '动作结束后切镜' }], shots: [{ durationSeconds: 5, visual: `画面${i}`, voiceover: `口播${i}`, analysis: `分析${i}`, subtitle: '500ml', camera: '近景推近' }, { durationSeconds: 5, visual: '第二镜头', voiceover: '第二段' }] });
    render(<FissionTasks {...base} storyboardDetail={{ variants: [variant(1), variant(2)] }} />);
    const table = screen.getByRole('region', { name: '仿写脚本统一分镜表' });
    for (const text of ['分析1', '画面1', '口播1', '500ml', '近景推近', '00:05.0 - 00:10.0']) expect(table).toHaveTextContent(text);
    expect(screen.getByText('建议1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '脚本 2' }));
    expect(table).toHaveTextContent('分析2');
    expect(screen.queryByText('建议1')).not.toBeInTheDocument();
    expect(screen.getByText('建议2')).toBeInTheDocument();
  });
  it('自定义七版及超过二十版，保留分镜并与裂变配置双向同步', () => {
    function Harness() {
      const [count, setCount] = useState(2);
      return <>
        <FissionTasks {...base} targetCount={count} onCountChange={setCount} />
        <FissionConfig aiOriginal count={count} advanced={false} onCount={setCount} onAdvanced={vi.fn()} onStart={vi.fn()} running={false} disabled={false} onRetry={vi.fn()} />
      </>;
    }
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: '裂变数量' });
    expect(input).toHaveValue(2);
    fireEvent.change(input, { target: { value: '7' } });
    expect(screen.getByTestId('content.storyboard.generate')).toHaveTextContent('还差 6 版');
    expect(screen.getByLabelText('增加裂变数量')).toBeEnabled();
    expect(screen.getByRole('spinbutton', { name: '裂变配置数量' })).toHaveValue(7);
    expect(screen.getByTestId('content.storyboard.detail')).toHaveTextContent('已保存的脚本');
    fireEvent.click(screen.getByLabelText('减少裂变数量'));
    expect(input).toHaveValue(6);
    fireEvent.change(screen.getByRole('spinbutton', { name: '裂变配置数量' }), { target: { value: '21' } });
    expect(input).toHaveValue(21);
    fireEvent.click(screen.getByLabelText('增加裂变数量'));
    expect(input).toHaveValue(22);
    expect(screen.getByTestId('content.storyboard.generate')).toHaveTextContent('还差 21 版');
  });

  it.each([{ disabled: true }, { storyboardLoading: true }])('处理中锁定数量 %j', busy => {
    render(<FissionTasks {...base} {...busy} />);
    expect(screen.getByRole('spinbutton', { name: '裂变数量' })).toBeDisabled();
  });

  it('尚未生成分镜时也能选择数量', () => {
    const onCountChange = vi.fn();
    render(<FissionTasks {...base} storyboard={false} storyboardDetail={null} onCountChange={onCountChange} />);
    fireEvent.change(screen.getByRole('spinbutton', { name: '裂变数量' }), { target: { value: '3' } });
    expect(onCountChange).toHaveBeenCalledWith(3);
  });

  it('只保留分镜阶段，错误信息仍在分镜区展示', () => {
    render(<FissionTasks {...base} error="分镜生成失败，请重试" />);
    expect(screen.queryByTestId('content.video.generate')).not.toBeInTheDocument();
    expect(screen.queryByText('生成新视频')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('分镜生成失败，请重试');
  });

  it.each(['', '0', '-1', '1.5', '9007199254740992'])('编辑无效数量 %s 时不提交，失焦恢复已保存数量', value => {
    const onCountChange = vi.fn();
    render(<FissionTasks {...base} onCountChange={onCountChange} />);
    const input = screen.getByRole('spinbutton', { name: '裂变数量' });
    fireEvent.change(input, { target: { value } });
    expect(onCountChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(input);
    expect(input).toHaveValue(2);
  });
});
