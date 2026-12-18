import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ErrorMonitorPage } from './ErrorMonitorPage';

const request=vi.hoisted(()=>vi.fn());
vi.mock('../../services/billing-api',()=>({billingRequest:request}));

it('shows evidence and queries a full task timeline after filtering errors',async()=>{
  request.mockResolvedValue({items:[{id:'entry-1',occurredAt:'2026-12-18T04:50:00Z',category:'file',severity:'error',
    module:'buyin-collector',code:'verify-duration-mismatch',stage:'verify',message:'归档文件与预览时长不符',
    suggestion:'检查预览和下载文件时长',taskId:'test-task',videoId:'7600000000000000001',details:{fileSeconds:15}}],total:1,
    pageInfo:{hasNextPage:false,hasPreviousPage:false}});
  const client=new QueryClient();
  render(<MemoryRouter><QueryClientProvider client={client}><ErrorMonitorPage/></QueryClientProvider></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('日志类型'),{target:{value:'file'}});
  fireEvent.change(screen.getByLabelText('错误码'),{target:{value:'verify-duration-mismatch'}});
  fireEvent.click(screen.getByRole('button',{name:'查询'}));
  await waitFor(()=>expect(request).toHaveBeenLastCalledWith('platform/error-monitor?category=file&code=verify-duration-mismatch&page=1',undefined,'GET'));
  fireEvent.click(await screen.findByRole('button',{name:'查看 verify-duration-mismatch 详情'}));
  expect(screen.getByText('检查预览和下载文件时长')).toBeVisible();
  expect(screen.getByText('15')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'查看此任务全部日志'}));
  await waitFor(()=>expect(request).toHaveBeenLastCalledWith('platform/error-monitor?taskId=test-task&page=1',undefined,'GET'));
  expect(screen.getByLabelText('任务 ID')).toHaveValue('test-task');
  expect(screen.getByLabelText('错误码')).toHaveValue('');
});
