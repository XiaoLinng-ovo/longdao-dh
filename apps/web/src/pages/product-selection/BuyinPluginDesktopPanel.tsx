import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Monitor, RefreshCw, X } from 'lucide-react';
import type RFB from '@novnc/novnc';
import { captureRequestIdentity } from '../../services/request-identity';
import './buyin-browser-login.css';

const path = '/api/v1/buyin-plugin-desktop';
type DesktopLease = { id: string; expiresAt: string };

async function desktopRequest<T>(suffix: string, identity: ReturnType<typeof captureRequestIdentity>['identity'], closing = false): Promise<T> {
  const response = await fetch(`${path}${suffix}`, {
    method: 'POST', credentials: 'same-origin', keepalive: closing,
    headers: { 'content-type': 'application/json', ...(identity ? {
      'x-expected-user-id': identity.userId, 'x-expected-workspace-id': identity.workspaceId ?? 'none',
    } : {}) },
    body: '{}', signal: closing ? undefined : AbortSignal.timeout(10_000),
  });
  const result = await response.json().catch(() => null) as { data?: T; error?: { message?: string } } | null;
  if (!response.ok || !result?.data) throw new Error(result?.error?.message || '无法连接店透视专用浏览器，请联系运维');
  return result.data;
}

function DesktopDialog({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const pointer = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    if (element?.showModal) element.showModal(); else element?.setAttribute('open', '');
    return () => { element?.close?.(); };
  }, []);

  useEffect(() => {
    const screen = canvas.current?.parentElement;
    const marker = pointer.current;
    if (!screen || !marker) return;
    const move = (event: PointerEvent | MouseEvent) => {
      const box = screen.getBoundingClientRect();
      const x = Math.max(0, Math.min(box.width, event.clientX - box.left));
      const y = Math.max(0, Math.min(box.height, event.clientY - box.top));
      marker.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('mousemove', move, true);
    window.addEventListener('pointerdown', move, true);
    window.addEventListener('mousedown', move, true);
    return () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('pointerdown', move, true);
      window.removeEventListener('mousedown', move, true);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let client: RFB | undefined;
    let lease: DesktopLease | undefined;
    let timer: number | undefined;
    let context: ReturnType<typeof captureRequestIdentity> | undefined;
    const disconnect = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      const active = client;
      client = undefined;
      active?.disconnect();
      const id = lease?.id;
      lease = undefined;
      if (id) void desktopRequest(`/${id}/close`, context?.identity, true).catch(() => {});
    };
    const fail = (message: string) => {
      if (disposed) return;
      setConnected(false);
      setError(message);
      disconnect();
    };
    setError('');
    setConnected(false);
    void (async () => {
      try {
        context = captureRequestIdentity();
        const { default: RemoteDesktop } = await import('@novnc/novnc');
        if (disposed) return;
        context.assertCurrent();
        lease = await desktopRequest<DesktopLease>('', context.identity);
        if (disposed || !canvas.current) { disconnect(); return; }
        context.assertCurrent();
        const url = new URL(`${path}/${lease.id}/socket`, window.location.origin);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        const expiresAt = Date.parse(lease.expiresAt);
        const active = client = new RemoteDesktop(canvas.current, url.href);
        active.scaleViewport = true;
        active.showDotCursor = true;
        timer = window.setTimeout(() => fail('未能建立远程画面连接，请重试'), 12_000);
        active.addEventListener('connect', () => {
          if (disposed || client !== active) return;
          window.clearTimeout(timer);
          timer = window.setTimeout(() => fail('远程操作已到期，请重新连接'), Math.max(0, expiresAt - Date.now()));
          setConnected(true);
          active.focus();
        });
        active.addEventListener('disconnect', () => {
          if (client === active) fail(Date.now() >= expiresAt - 1000 ? '远程操作已到期，请重新连接' : '专用浏览器连接已断开，请重试');
        });
        active.addEventListener('credentialsrequired', () => {
          if (client === active) fail('远程显示服务配置不匹配，请联系运维');
        });
      } catch (cause) {
        fail(cause instanceof Error && cause.name !== 'TimeoutError' ? cause.message : '店透视远程连接超时，请重试');
      }
    })();
    return () => { disposed = true; disconnect(); };
  }, [attempt]);

  return createPortal(<dialog ref={dialog} className="buyin-login-dialog buyin-desktop-dialog" aria-labelledby="buyin-desktop-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header>
      <h3 id="buyin-desktop-title">登录店透视</h3>
      <button type="button" className="icon-btn" title="关闭远程操作" aria-label="关闭远程操作" onClick={onClose}><X size={18} /></button>
    </header>
    <div className="buyin-desktop-screen" aria-busy={!connected && !error}>
      <div ref={canvas} className="buyin-desktop-canvas" aria-label="专用浏览器画面" />
      <div ref={pointer} className={`buyin-desktop-pointer${connected ? ' is-connected' : ''}`} aria-hidden="true">
        <svg viewBox="0 0 24 24" width="26" height="26" fill="#ffd400" stroke="#111" strokeWidth="1.7" strokeLinejoin="round"><path d="M4 2.5 19.5 12l-7.1 1.3 4.1 7.3-3.1 1.7-4.1-7.3L4 20.1Z" /></svg>
      </div>
      {!connected && <div className="buyin-desktop-message">
        {error ? <><p role="alert">{error}</p><button type="button" className="btn outline" onClick={() => setAttempt(value => value + 1)}><RefreshCw size={15} />重试连接</button></>
          : <p role="status">正在连接专用浏览器…</p>}
      </div>}
    </div>
    <footer><span role="status">{connected ? '专用浏览器已连接' : '专用浏览器未连接'}</span>
      <button type="button" className="btn outline" onClick={onClose}>结束远程操作</button>
    </footer>
  </dialog>, document.body);
}

export function BuyinPluginDesktopPanel({ role, collectionActive }: { role?: string | null; collectionActive: boolean }) {
  const [open, setOpen] = useState(false);
  if (role !== 'platform_admin') return null;
  return <>
    <button type="button" className="btn outline buyin-desktop-button" disabled={collectionActive}
      title={collectionActive ? '请先暂停采集' : '连接专用浏览器'} onClick={() => setOpen(true)}><Monitor size={16} />登录店透视</button>
    {open && <DesktopDialog onClose={() => setOpen(false)} />}
  </>;
}
