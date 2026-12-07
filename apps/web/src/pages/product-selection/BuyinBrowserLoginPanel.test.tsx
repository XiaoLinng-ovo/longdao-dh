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

it.each((['buyin', 'video'] as const).flatMap(kind => ['tenant_admin', 'brand_operator', 'agency_operator', null, undefined].map(role => ({kind, role}))))('hides $kind login and makes no request for $role', ({kind, role}) => {
  const client = api();
  const { container } = render(<BuyinBrowserLoginPanel role={role} kind={kind} api={client} />);
  expect(container).toBeEmptyDOMElement();
  expect(client.get).not.toHaveBeenCalled();
  expect(client.start).not.toHaveBeenCalled();
  expect(client.command).not.toHaveBeenCalled();
  expect(client.cancel).not.toHaveBeenCalled();
});

it.each((['buyin', 'video'] as const).flatMap(kind => [
  {status:401, code:'UNAUTHENTICATED', message:'本系统登录已过期'},
  {status:403, code:'PLATFORM_ADMIN_REQUIRED', message:'仅平台管理员可操作'},
  {status:403, code:'WORKSPACE_ACCESS_DENIED', message:'请选择有访问权限的企业'},
].map(failure => ({kind, ...failure}))))('$kind stops polling and removes screenshots on $code', async ({kind, status, code, message}) => {
  vi.useFakeTimers();
  try {
    const client=api();
    client.get=vi.fn().mockResolvedValue(waiting);
    render(<BuyinBrowserLoginPanel role="platform_admin" kind={kind} api={client} />);
    await act(async()=>{});
    const label=kind==='video'?'原视频':'百应';
    fireEvent.click(screen.getByRole('button',{name:`登录${label}`}));
    await act(async()=>{});
    expect(screen.getByAltText(`${label}登录页面`)).toBeInTheDocument();
    client.command=vi.fn().mockRejectedValue({status,code});
    fireEvent.click(screen.getByRole('button',{name:'刷新二维码'}));
    await act(async()=>{});
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByAltText(`${label}登录页面`)).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'重新连接'})).not.toBeInTheDocument();
    const calls=vi.mocked(client.get).mock.calls.length;
    await act(async()=>{await vi.advanceTimersByTimeAsync(31000);});
    expect(client.get).toHaveBeenCalledTimes(calls);
    fireEvent.click(screen.getByRole('button',{name:`关闭${label}登录`}));
    fireEvent.click(screen.getByRole('button',{name:`登录${label}`}));
    await act(async()=>{});
    expect(client.get).toHaveBeenCalledTimes(calls);
    expect(client.start).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
  } finally { vi.useRealTimers(); }
});

it('ignores an old start even after administrator access returns',async()=>{
  const client=api();
  let finish!:(value:BuyinBrowserLogin)=>void;
  client.start=vi.fn(()=>new Promise<BuyinBrowserLogin>(resolve=>{finish=resolve;}));
  const {rerender}=render(<BuyinBrowserLoginPanel role="platform_admin" kind="video" api={client} />);
  await waitFor(()=>expect(client.get).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button',{name:'登录原视频'}));
  rerender(<BuyinBrowserLoginPanel role="tenant_admin" kind="video" api={client} />);
  rerender(<BuyinBrowserLoginPanel role="platform_admin" kind="video" api={client} />);
  await act(async()=>{finish(waiting);});
  fireEvent.click(screen.getByRole('button',{name:'登录原视频'}));
  expect(client.start).toHaveBeenCalledTimes(2);
  expect(screen.queryByAltText('原视频登录页面')).not.toBeInTheDocument();
  await act(async()=>{finish(waiting);});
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

it.each(['buyin', 'video'] as const)('removes the %s login screenshot and dialog on role demotion, including late start responses', async kind => {
  const client = api();
  let finish!: (value: BuyinBrowserLogin) => void;
  client.start = vi.fn(() => new Promise<BuyinBrowserLogin>(resolve => { finish = resolve; }));
  const { rerender } = render(<BuyinBrowserLoginPanel role="platform_admin" kind={kind} api={client} />);
  await waitFor(() => expect(client.get).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: kind==='video'?'登录原视频':'登录百应' }));
  rerender(<BuyinBrowserLoginPanel role="tenant_admin" kind={kind} api={client} />);
  await act(async () => { finish(waiting); });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByAltText(kind==='video'?'原视频登录页面':'百应登录页面')).not.toBeInTheDocument();
});

it.each(['buyin','video'] as const)('%s never starts a browser after the initial status request denies access',async kind=>{
  vi.useFakeTimers();
  try{
    const client=api();
    client.get=vi.fn().mockRejectedValue({status:403,code:'PLATFORM_ADMIN_REQUIRED'});
    render(<BuyinBrowserLoginPanel role="platform_admin" kind={kind} api={client} />);
    await act(async()=>{});
    fireEvent.click(screen.getByRole('button',{name:kind==='video'?'登录原视频':'登录百应'}));
    await act(async()=>{await vi.advanceTimersByTimeAsync(31000);});
    expect(client.get).toHaveBeenCalledOnce();
    expect(client.start).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('仅平台管理员可操作');
    expect(screen.queryByRole('button',{name:'重新连接'})).not.toBeInTheDocument();
  }finally{vi.useRealTimers();}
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

it('offers reconnect after a failed initial status read and a failed start', async () => {
  const client=api();
  client.get=vi.fn().mockRejectedValue(new Error('Service unavailable'));
  client.start=vi.fn().mockRejectedValue(new Error('Connection refused'));
  render(<BuyinBrowserLoginPanel role="platform_admin" kind="video" api={client} />);
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button',{name:'登录原视频'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection refused');
  expect(screen.getByRole('status')).toHaveTextContent('登录页面暂不可用');
  client.get=vi.fn().mockResolvedValue(disconnected);
  client.start=vi.fn().mockResolvedValue(waiting);
  fireEvent.click(screen.getByRole('button',{name:'重新连接'}));
  expect(await screen.findByAltText('原视频登录页面')).toBeInTheDocument();
  expect(client.start).toHaveBeenCalledOnce();
});

it('reconnect recovers an existing verification session without restarting it',async()=>{
  const client=api();
  client.get=vi.fn().mockResolvedValue(waiting);
  client.command=vi.fn().mockRejectedValue(new Error('Network lost'));
  render(<BuyinBrowserLoginPanel role="platform_admin" kind="video" api={client} />);
  await waitFor(()=>expect(client.get).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button',{name:'登录原视频'}));
  fireEvent.click(await screen.findByRole('button',{name:'刷新二维码'}));
  await screen.findByText('Network lost');
  fireEvent.click(screen.getByRole('button',{name:'重新连接'}));
  await waitFor(()=>expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(client.cancel).not.toHaveBeenCalled();
  expect(client.start).not.toHaveBeenCalled();
  expect(screen.getByAltText('原视频登录页面')).toBeInTheDocument();
});

it('a browser that never supplies an image has a timed recovery path',async()=>{
  vi.useFakeTimers();
  try {
    const client=api();
    client.get=vi.fn().mockResolvedValue({id:'stuck',status:'starting',busy:false});
    render(<BuyinBrowserLoginPanel role="platform_admin" kind="video" api={client} />);
    await act(async()=>{});
    fireEvent.click(screen.getByRole('button',{name:'登录原视频'}));
    await act(async()=>{await vi.advanceTimersByTimeAsync(30001);});
    expect(screen.getByRole('alert')).toHaveTextContent('加载超时');
    fireEvent.click(screen.getByRole('button',{name:'重新连接'}));
    await act(async()=>{});
    expect(client.cancel).toHaveBeenCalledWith('stuck');
    expect(client.start).toHaveBeenCalledOnce();
    expect(screen.getByAltText('原视频登录页面')).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('a never-settling start times out and late results cannot replace recovered state',async()=>{
  vi.useFakeTimers();
  try {
    const client=api();
    let finish!:(value:BuyinBrowserLogin)=>void;
    client.start=vi.fn(()=>new Promise<BuyinBrowserLogin>(resolve=>{finish=resolve;}));
    render(<BuyinBrowserLoginPanel role="platform_admin" kind="video" api={client} />);
    await act(async()=>{});
    fireEvent.click(screen.getByRole('button',{name:'登录原视频'}));
    await act(async()=>{await vi.advanceTimersByTimeAsync(45001);});
    expect(screen.getByRole('button',{name:'重新连接'})).toBeEnabled();
    client.get=vi.fn().mockResolvedValue(waiting);
    fireEvent.click(screen.getByRole('button',{name:'重新连接'}));
    await act(async()=>{});
    await act(async()=>{finish({id:'late',status:'failed',busy:false});});
    expect(screen.getByAltText('原视频登录页面')).toBeInTheDocument();
    expect(client.start).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
