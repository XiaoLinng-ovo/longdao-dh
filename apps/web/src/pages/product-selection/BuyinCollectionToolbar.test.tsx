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
