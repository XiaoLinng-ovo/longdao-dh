import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComprehensivePromptPanel } from './ComprehensivePromptPanel';

const value={version:1 as const,fingerprint:'fingerprint',prompt:'原综合提示词',advisoryNotes:['用户资料尚未独立核实']};
describe('综合创作提示词',()=>{
  it('完整显示和编辑，显式保存，不自动请求模型',()=>{
    const save=vi.fn(),reintegrate=vi.fn(),dirty=vi.fn();
    render(<ComprehensivePromptPanel value={value} disabled={false} onSave={save} onReintegrate={reintegrate} onDirtyChange={dirty}/>);
    fireEvent.click(screen.getByText('综合创作提示词'));
    fireEvent.change(screen.getByRole('textbox',{name:'综合创作提示词'}),{target:{value:'用户修改的完整创作任务'}});
    expect(dirty).toHaveBeenLastCalledWith(true);expect(reintegrate).not.toHaveBeenCalled();
    expect(screen.getByRole('button',{name:'重新整合并创作'})).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'保存提示词'}));
    expect(save).toHaveBeenCalledWith({...value,prompt:'用户修改的完整创作任务'});
  });
  it('重新整合仅由用户明确点击触发，运行中禁止编辑和重发',()=>{
    const save=vi.fn(),reintegrate=vi.fn(),dirty=vi.fn();
    const view=render(<ComprehensivePromptPanel value={value} disabled={false} onSave={save} onReintegrate={reintegrate} onDirtyChange={dirty}/>);
    fireEvent.click(screen.getByText('综合创作提示词'));
    expect(reintegrate).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'重新整合并创作'}));
    expect(reintegrate).toHaveBeenCalledOnce();
    view.rerender(<ComprehensivePromptPanel value={value} disabled onSave={save} onReintegrate={reintegrate} onDirtyChange={dirty}/>);
    expect(screen.getByRole('textbox',{name:'综合创作提示词'})).toBeDisabled();expect(screen.getByRole('button',{name:'重新整合并创作'})).toBeDisabled();
  });
});
