import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ContentFissionPage } from './ContentFissionPage';

describe('ContentFissionPage', () => {
  it('keeps the content production workflow and guards generation prerequisites', async () => {
    const notify = vi.fn();
    const onStateChange = vi.fn();
    function Harness() {
      const [state, setState] = useState({ count: 5, approved: false });
      return <ContentFissionPage
        count={state.count}
        approved={state.approved}
        onCountChange={(count) => { onStateChange({ count }); setState((current) => ({ ...current, count })); }}
        onApprovedChange={(approved) => { onStateChange({ approved }); setState((current) => ({ ...current, approved })); }}
        onNotify={notify}
        onPushToAdflow={vi.fn()}
      />;
    }

    render(<Harness />);
    expect(screen.getByTestId('content.fission.generate')).toBeDisabled();

    fireEvent.click(screen.getAllByTestId('content.frame.switch')[1]);
    expect(screen.getByText('画面 2')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('content.analysis.edit'), { target: { value: '新的文案钩子' } });
    expect(screen.getByDisplayValue('新的文案钩子')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存微调' }));
    expect(notify).toHaveBeenCalledWith('分析结果已保存');

    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    fireEvent.click(screen.getByTestId('content.video.generate'));
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    expect(screen.getByText('正在生成...')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('裂变视频 5')).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText('增加裂变数量'));
    expect(onStateChange).toHaveBeenLastCalledWith({ count: 6 });
    fireEvent.click(screen.getByTestId('content.fission.approve'));
    fireEvent.click(screen.getByTestId('content.export'));
    expect(notify).toHaveBeenCalledWith('已批量导出 5 条视频');
  });

  it('surfaces generation failures and retries from the persisted analysis fields', async () => {
    const notify = vi.fn();
    let call = 0;
    const generate = vi.fn().mockImplementation(() => {
      call += 1;
      if (call === 1) return Promise.reject(new Error('服务暂时不可用'));
      return Promise.resolve([{ id: 'fa1', title: '重试成功素材', productId: 'p1', videoId: 'v1', version: 1 }]);
    });
    render(<ContentFissionPage count={3} approved={false} generate={generate} onCountChange={vi.fn()} onApprovedChange={vi.fn()} onNotify={notify} onPushToAdflow={vi.fn()} />);

    fireEvent.change(screen.getByTestId('content.analysis.scene'), { target: { value: '户外场景' } });
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    fireEvent.click(screen.getByTestId('content.video.generate'));
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    await waitFor(() => expect(screen.getByTestId('content.fission.retry')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('服务暂时不可用');

    fireEvent.click(screen.getByTestId('content.fission.retry'));
    await waitFor(() => expect(screen.getByText('重试成功素材')).toBeInTheDocument());
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('clamps fission count and requires approval before pushing to adflow', async () => {
    const notify = vi.fn();
    const onPushToAdflow = vi.fn();
    function Harness() {
      const [count, setCount] = useState(20);
      const [approved, setApproved] = useState(false);
      return <ContentFissionPage count={count} approved={approved} onCountChange={setCount} onApprovedChange={setApproved} onNotify={notify} onPushToAdflow={onPushToAdflow} />;
    }

    render(<Harness />);
    fireEvent.click(screen.getByLabelText('增加裂变数量'));
    expect(screen.getByText('20')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    fireEvent.click(screen.getByTestId('content.video.generate'));
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    await waitFor(() => expect(screen.getByText('裂变视频 20')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('content.push.adflow'));
    expect(notify).toHaveBeenCalledWith('请先审核通过');
    fireEvent.click(screen.getByTestId('content.fission.approve'));
    fireEvent.click(screen.getByTestId('content.push.adflow'));
    expect(onPushToAdflow).toHaveBeenCalledOnce();
  });

});
