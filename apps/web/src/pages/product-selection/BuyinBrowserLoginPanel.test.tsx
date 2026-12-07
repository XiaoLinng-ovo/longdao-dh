import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BuyinBrowserLoginPanel, type BrowserLoginApi } from './BuyinBrowserLoginPanel';
import type { BuyinBrowserLogin } from '../../features/workspace/types';

const disconnected: BuyinBrowserLogin = { id: '', status: 'disconnected', busy: false };
const waiting: BuyinBrowserLogin = { id: 'session-1', status: 'waiting', busy: false, image: 'data:image/jpeg;base64,aGVsbG8=', width: 1000, height: 740 };
function api(): BrowserLoginApi {
  return { get: vi.fn().mockResolvedValue(disconnected), start: vi.fn().mockResolvedValue(waiting),
    command: vi.fn().mockResolvedValue({ accepted: true }), cancel: vi.fn().mockResolvedValue(disconnected) };
}

it('reconnects a failed session inside the open dialog', async () => {
  const client = api();
  client.get = vi.fn().mockResolvedValue(waiting);
  render(<BuyinBrowserLoginPanel role="platform_admin" kind="video" api={client} />);
  await waitFor(() => expect(client.get).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: /^登录原视频$/ }));
  expect(await screen.findByAltText('原视频登录页面')).toBeInTheDocument();
  client.get = vi.fn().mockResolvedValue({ id: 'session-1', status: 'failed', busy: false, error: 'Browser closed' });
  fireEvent.click(await screen.findByRole('button', { name: '重新连接' }));
  await waitFor(() => expect(client.start).toHaveBeenCalledOnce());
  expect(await screen.findByAltText('原视频登录页面')).toBeInTheDocument();
});

it.each(['tenant_admin', 'brand_operator', 'agency_operator'])('hides browser login and makes no request for %s', role => {
  const client = api();
  const { container } = render(<BuyinBrowserLoginPanel role={role} api={client} />);
  expect(container).toBeEmptyDOMElement();
  expect(client.get).not.toHaveBeenCalled();
});

it('starts login from the page, displays the official page image and refreshes without server desktop', async () => {
  const client = api();
  render(<BuyinBrowserLoginPanel role="platform_admin" api={client} />);
  await waitFor(() => expect(client.get).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: '登录百应' }));
  expect(await screen.findByAltText('百应登录页面')).toBeInTheDocument();
  expect(client.start).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '刷新二维码' }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith('session-1', { type: 'refresh' }));
  fireEvent.click(screen.getByRole('button', { name: '关闭百应登录' }));
  fireEvent.click(screen.getByRole('button', { name: '退出百应登录' }));
  await waitFor(() => expect(client.cancel).toHaveBeenCalledWith('session-1'));
});

it('removes the login screenshot and dialog on role demotion, including late start responses', async () => {
  const client = api();
  let finish!: (value: BuyinBrowserLogin) => void;
  client.start = vi.fn(() => new Promise<BuyinBrowserLogin>(resolve => { finish = resolve; }));
  const { rerender } = render(<BuyinBrowserLoginPanel role="platform_admin" api={client} />);
  await waitFor(() => expect(client.get).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: '登录百应' }));
  rerender(<BuyinBrowserLoginPanel role="tenant_admin" api={client} />);
  await act(async () => { finish(waiting); });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByAltText('百应登录页面')).not.toBeInTheDocument();
});

it('keeps an operation error visible across successful screenshot polls', async () => {
  const client = api();
  client.get = vi.fn().mockResolvedValue(waiting);
  client.command = vi.fn().mockRejectedValue(new Error('Input rejected'));
  render(<BuyinBrowserLoginPanel role="platform_admin" api={client} />);
  await waitFor(() => expect(client.get).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: '登录百应' }));
  fireEvent.click(await screen.findByRole('button', { name: '刷新二维码' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Input rejected');
  const polls = vi.mocked(client.get).mock.calls.length;
  await waitFor(() => expect(vi.mocked(client.get).mock.calls.length).toBeGreaterThan(polls));
  expect(screen.getByRole('alert')).toHaveTextContent('Input rejected');
});
