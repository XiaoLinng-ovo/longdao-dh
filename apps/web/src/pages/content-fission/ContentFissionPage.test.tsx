import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContentFissionPage } from './ContentFissionPage';

describe('ContentFissionPage', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it('keeps the content production workflow and guards generation prerequisites', async () => {
    const createUrl = vi.fn().mockReturnValue('blob:manifest');
    class DownloadURL extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = vi.fn();
    }
    vi.stubGlobal('URL', DownloadURL);
    const downloadClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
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
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('请先生成并确认原创分镜脚本');
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));

    expect(screen.queryByTestId('content.frame.switch')).not.toBeInTheDocument();
    expect(screen.getByText('待抽取原视频关键帧')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('content.analysis.edit'), { target: { value: '新的文案钩子' } });
    expect(screen.getByDisplayValue('新的文案钩子')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存微调' }));
    expect(notify).toHaveBeenCalledWith('分析结果已保存');

    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    expect(screen.queryByTestId('content.video.generate')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('content.fission.generate')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    expect(screen.getByText('正在生成...')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('裂变视频 5')).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText('增加裂变数量'));
    expect(onStateChange).toHaveBeenLastCalledWith({ count: 6 });
    expect(screen.queryByTestId('content.fission.approve')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('content.export'));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Excel 素材表已导出'), { timeout: 5000 });
    expect(createUrl).toHaveBeenCalledOnce();
    expect(downloadClick).toHaveBeenCalledOnce();
    downloadClick.mockRestore();
    vi.unstubAllGlobals();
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
    await waitFor(() => expect(screen.getByTestId('content.fission.generate')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    await waitFor(() => expect(screen.getByTestId('content.fission.retry')).toBeInTheDocument());
    expect(screen.getByRole('alertdialog')).toHaveTextContent('服务暂时不可用');
    expect(notify).not.toHaveBeenCalledWith('服务暂时不可用');
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));

    fireEvent.click(screen.getByTestId('content.fission.retry'));
    await waitFor(() => expect(screen.getByText('重试成功素材')).toBeInTheDocument());
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('requires no fission review and hides pushing to the separate advertising system', async () => {
    const notify = vi.fn();
    const onPushToAdflow = vi.fn();
    function Harness() {
      const [count, setCount] = useState(20);
      const [approved, setApproved] = useState(false);
      return <ContentFissionPage count={count} approved={approved} onCountChange={setCount} onApprovedChange={setApproved} onNotify={notify} onPushToAdflow={onPushToAdflow} />;
    }

    render(<Harness />);
    fireEvent.click(screen.getByLabelText('增加裂变数量'));
    expect(screen.getByRole('spinbutton', { name: '裂变配置数量' })).toHaveValue(21);
    fireEvent.click(screen.getByTestId('content.storyboard.generate'));
    await waitFor(() => expect(screen.getByTestId('content.fission.generate')).toBeEnabled());
    fireEvent.click(screen.getByTestId('content.fission.generate'));
    await waitFor(() => expect(screen.getByText('裂变视频 21')).toBeInTheDocument());
    expect(screen.queryByTestId('content.push.adflow')).not.toBeInTheDocument();
    expect(screen.queryByTestId('content.fission.approve')).not.toBeInTheDocument();
    expect(screen.queryByTestId('content.push.adflow')).not.toBeInTheDocument();
    expect(onPushToAdflow).not.toHaveBeenCalled();
  });

});
