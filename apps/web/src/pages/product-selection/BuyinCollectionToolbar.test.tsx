import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BuyinCollectionNotice, BuyinCollectionToolbar } from './BuyinCollectionToolbar';

it('keeps collection controls and progress in a named management section', () => {
  render(<BuyinCollectionToolbar status="采集已暂停" tone="yellow" progress="已入库 12 / 20 条商品"><button>继续采集</button></BuyinCollectionToolbar>);
  expect(screen.getByRole('region', {name: '数据采集管理'})).toContainElement(screen.getByRole('button', {name: '继续采集'}));
  expect(screen.getByText('已入库 12 / 20 条商品')).toBeInTheDocument();
});

it('collapses lengthy collector logs until explicitly expanded', () => {
  render(<BuyinCollectionNotice title="最近一次采集未完成" message={'BUYIN_COLLECTOR_EXIT_1\n' + 'long diagnostic '.repeat(100)} />);
  const details = screen.getByText(/最近一次采集未完成/).closest('details')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('pre')).toHaveTextContent('BUYIN_COLLECTOR_EXIT_1');
  fireEvent.click(screen.getByText(/最近一次采集未完成/));
  expect(details.querySelector('pre')).toBeInTheDocument();
});

it('shows per-video conclusions, safe evidence and pagination even without a generic error', () => {
  const preview = { productId: '42', videoId: '7600000000000000001', stage: '点击前预览', code: 'preview-media-load-error',
    conclusion: '播放器报告媒体加载错误，未点击。', check: '查看媒体请求。', evidence: { mediaCode: 4 } };
  const diagnostics = Array.from({ length: 20 }, (_, index) => ({ ...preview, videoId: String(1000000000 + index) }));
  render(<BuyinCollectionNotice title="原视频入库失败" diagnostics={[...diagnostics, {
    productId: '42', videoId: '7600000000000000002', stage: '视频上传', code: 'archive-storage-video-put-timeout',
    conclusion: '对象写入超时。', check: '检查存储连通性。',
  }]} />);
  const details = screen.getByText('原视频入库失败').closest('details')!;
  details.open = true;
  expect(screen.getAllByText('mediaCode=4')).toHaveLength(20);
  fireEvent.click(screen.getByRole('button', {name: '下一页诊断'}));
  expect(screen.getByText('视频上传：对象写入超时。')).toBeInTheDocument();
  expect(screen.getByText('排查：检查存储连通性。')).toBeInTheDocument();
  expect(screen.queryByText('mediaCode=4')).not.toBeInTheDocument();
});
