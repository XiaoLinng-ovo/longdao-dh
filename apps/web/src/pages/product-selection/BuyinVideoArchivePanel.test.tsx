import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { BuyinVideoArchivePanel } from './BuyinVideoArchivePanel';

function client() {
  return {get: vi.fn(async () => ({enabled: true, worker: {online: true, state: 'ready', detail: '等待原视频入库任务'}, counts: {awaiting_rpa: 2, succeeded: 3, failed: 1},
    failed: [{sourceId: 'source', title: '测试视频', attempts: 3, error: 'HTTP 404'}]})),
  backfill: vi.fn(async () => ({queued: 2})), retry: vi.fn(async () => ({queued: 1}))};
}
describe('original video archive administration', () => {
  it('shows skipped invalid sources separately from failures',async()=>{
    const api=client();
    const value=await api.get();
    api.get=vi.fn().mockResolvedValue({...value,counts:{...value.counts,cancelled:2}});
    render(<BuyinVideoArchivePanel role="platform_admin" api={api} />);
    expect(await screen.findByText('已跳过 2')).toBeInTheDocument();
    expect(screen.getByText('失败 1')).toBeInTheDocument();
  });
  it.each(['tenant_admin', 'member', null])('does not expose controls or fetch status for %s', role => {
    const api = client(); const {container} = render(<BuyinVideoArchivePanel role={role} api={api} />);
    expect(container).toBeEmptyDOMElement(); expect(api.get).not.toHaveBeenCalled();
  });
  it('shows real completion counts and supports historical backfill and explicit retry', async () => {
    const api = client(); render(<BuyinVideoArchivePanel role="platform_admin" api={api} />);
    await screen.findByText(/已入库 3/);
    fireEvent.click(screen.getByRole('button', {name: '补下载历史视频'}));
    await screen.findByText('已加入 2 条原视频任务'); expect(api.backfill).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.getByRole('button', {name: '重试失败视频'})).toBeEnabled());
    fireEvent.click(screen.getByRole('button', {name: '重试失败视频'}));
    await screen.findByText('已加入 1 条原视频任务'); expect(api.retry).toHaveBeenCalledOnce();
    expect(screen.getByText(/HTTP 404/)).toBeInTheDocument();
  });
});
