import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FissionValidationModal } from './FissionValidationModal';

describe('FissionValidationModal', () => {
  it('requires explicit confirmation and keeps keyboard focus in the dialog', () => {
    const onClose = vi.fn();
    render(<FissionValidationModal message="请补齐商品资料" onClose={onClose} />);
    const dialog = screen.getByRole('alertdialog', { name: '操作提示' });
    const confirm = screen.getByRole('button', { name: '确认关闭' });
    expect(dialog).toHaveAccessibleDescription('请补齐商品资料');
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.keyDown(document, { key: 'Tab' });
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    fireEvent.click(dialog.parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();
    expect(confirm).toHaveFocus();
    fireEvent.click(confirm);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes on confirmation and restores focus to the initiating button', () => {
    function Harness() {
      const [message, setMessage] = useState('');
      return <><button onClick={() => setMessage('保存失败')}>保存</button>
        <FissionValidationModal message={message} onClose={() => setMessage('')} /></>;
    }
    render(<Harness />);
    const save = screen.getByRole('button', { name: '保存' });
    save.focus();
    fireEvent.click(save);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('保存失败');
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(save).toHaveFocus();
  });

  it('does not render for empty messages', () => {
    render(<FissionValidationModal message=" " onClose={vi.fn()} />);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
  it('supports a recovery action that returns focus to the relevant form', () => {
    function Harness() {
      const target=useRef<HTMLDivElement>(null),[message,setMessage]=useState('');
      return <><div ref={target} tabIndex={-1} aria-label="商品资料区"/><button onClick={()=>setMessage('请先确认并保存商品资料')}>生成分镜</button>
        <FissionValidationModal message={message} onClose={()=>setMessage('')} closeLabel="去保存确认商品资料" returnFocusRef={target}/></>;
    }
    render(<Harness/>);
    fireEvent.click(screen.getByRole('button',{name:'生成分镜'}));
    expect(screen.getByRole('button',{name:'去保存确认商品资料'})).toHaveFocus();
    fireEvent.click(screen.getByRole('button',{name:'去保存确认商品资料'}));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('商品资料区')).toHaveFocus();
  });
});
