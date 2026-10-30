import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OperationProgress } from './OperationProgress';
import { useOperationFeedback } from './useOperationFeedback';

describe('模块操作加载', () => {
  it('仅活动状态显示小手机和加载条，未知进度不编造百分比', () => {
    const view=render(<OperationProgress active={false} title="保存设置" />);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    view.rerender(<OperationProgress title="保存设置" />);
    expect(screen.getByRole('status')).toHaveTextContent('保存设置');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(document.querySelector('.loading-phone')).not.toBeNull();
    view.rerender(<OperationProgress title="视频打包" value={25} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow','25');
    expect(screen.getByText('25%')).toBeInTheDocument();
  });

  it.each([false,true])('覆盖整个请求周期并阻止重复提交，失败=%s', async fail => {
    let resolve!:()=>void,reject!:(error:Error)=>void;
    const pending=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
    const action=vi.fn(()=>pending);
    const onError=vi.fn();
    function Controls(){const {operation,run}=useOperationFeedback();return <>
      <button onClick={()=>void run('正在保存',action).catch(onError)}>提交</button>
      <OperationProgress active={Boolean(operation)} title={operation}/>
    </>;}
    render(<Controls/>);
    fireEvent.click(screen.getByText('提交'));fireEvent.click(screen.getByText('提交'));
    expect(action).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    await act(async()=>{if(fail)reject(new Error('保存失败'));else resolve();});
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(onError).toHaveBeenCalledTimes(fail?1:0);
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
  });
});

