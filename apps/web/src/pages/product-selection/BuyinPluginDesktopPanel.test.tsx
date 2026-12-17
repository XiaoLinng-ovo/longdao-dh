import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BuyinPluginDesktopPanel } from './BuyinPluginDesktopPanel';

const { connections } = vi.hoisted(() => ({ connections: [] as Array<EventTarget & { disconnect: ReturnType<typeof vi.fn>; url: string }> }));
vi.mock('@novnc/novnc', () => ({ default: class extends EventTarget {
  disconnect = vi.fn();
  focus = vi.fn();
  constructor(_element: Element, readonly url: string) { super(); connections.push(this); }
} }));

const prefix = '/api/v1/buyin-plugin-desktop';
const id = '11111111-1111-4111-8111-111111111111';
const ok = () => Response.json({ data: { id, expiresAt: new Date(Date.now() + 60_000).toISOString() } });

afterEach(() => { vi.unstubAllGlobals(); connections.length = 0; });

it('limits the desktop entry to platform administrators and disables it during collection', () => {
  const { rerender } = render(<BuyinPluginDesktopPanel role="tenant_admin" collectionActive={false} />);
  expect(screen.queryByRole('button', { name: '登录店透视' })).not.toBeInTheDocument();
  rerender(<BuyinPluginDesktopPanel role="platform_admin" collectionActive />);
  expect(screen.getByRole('button', { name: '登录店透视' })).toBeDisabled();
});

it('shows a failed start, retries, and closes a connected desktop lease', async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ error: { message: '请先连接百应' } }, { status: 409 })).mockImplementation(async () => ok());
  vi.stubGlobal('fetch', request);
  render(<BuyinPluginDesktopPanel role="platform_admin" collectionActive={false} />);
  fireEvent.click(screen.getByRole('button', { name: '登录店透视' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('请先连接百应');
  fireEvent.click(screen.getByRole('button', { name: '重试连接' }));
  await waitFor(() => expect(connections).toHaveLength(1));
  expect(new URL(connections[0].url).pathname).toBe(`${prefix}/${id}/socket`);
  act(() => { connections[0].dispatchEvent(new Event('connect')); });
  expect(await screen.findByText('专用浏览器已连接')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '结束远程操作' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(connections[0].disconnect).toHaveBeenCalledOnce();
  expect(request).toHaveBeenLastCalledWith(`${prefix}/${id}/close`, expect.objectContaining({ keepalive: true, credentials: 'same-origin' }));
});
