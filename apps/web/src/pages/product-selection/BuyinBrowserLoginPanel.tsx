import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LogIn, LogOut, RefreshCw, Send, X } from 'lucide-react';
import type { BuyinBrowserLogin, BuyinBrowserLoginCommand } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';
import './buyin-browser-login.css';

export type BrowserLoginApi = {
  get(): Promise<BuyinBrowserLogin>;
  start(): Promise<BuyinBrowserLogin>;
  command(id: string, command: BuyinBrowserLoginCommand): Promise<{ accepted: boolean }>;
  cancel(id: string): Promise<BuyinBrowserLogin>;
};

function LoginDialog({ login, busy, error, onClose, command, kind = 'buyin' }: {
  login?: BuyinBrowserLogin; busy: boolean; error: string; onClose(): void;
  kind?: 'buyin' | 'video';
  command(value: BuyinBrowserLoginCommand): Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = kind === 'video' ? '原视频' : '百应';
  const screen = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const pointer = useRef<{ x: number; y: number } | undefined>(undefined);
  useEffect(() => {
    const node = dialog.current;
    if (node?.showModal) node.showModal(); else node?.setAttribute('open', '');
    return () => { node?.close?.(); };
  }, []);
  const hasImage = Boolean(login?.image);
  useEffect(() => {
    const element = screen.current;
    if (!element || !hasImage) return;
    const align = () => { element.scrollLeft = element.scrollWidth - element.clientWidth; };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(align);
    observer?.observe(element);
    align();
    window.addEventListener('resize', align);
    return () => { observer?.disconnect(); window.removeEventListener('resize', align); };
  }, [hasImage]);
  return createPortal(<dialog className="buyin-login-dialog" ref={dialog} aria-labelledby={`${kind}-login-title`}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h3 id={`${kind}-login-title`}>{label}扫码登录</h3><button className="icon-btn" type="button" title="关闭" aria-label={`关闭${label}登录`} onClick={onClose}><X size={18} /></button></header>
    <div ref={screen} className="buyin-login-screen" aria-busy={busy || login?.status === 'starting'}>
      {login?.status === 'ready' ? <p role="status">{kind === 'video' ? '原视频账号已连接，后台将继续入库' : '百应已登录，可关闭此窗口并开始采集'}</p>
        : login?.image ? <img src={login.image} alt={`${label}登录页面`} draggable={false} onLoad={event => {
          const parent = event.currentTarget.parentElement;
          if (parent) parent.scrollLeft = parent.scrollWidth - parent.clientWidth;
        }} onPointerDown={event => {
          const box = event.currentTarget.getBoundingClientRect();
          pointer.current = { x: (event.clientX - box.left) / box.width * (login.width ?? 1440), y: (event.clientY - box.top) / box.height * (login.height ?? 900) };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }} onPointerCancel={() => { pointer.current = undefined; }} onPointerUp={event => {
          if (busy) return;
          const box = event.currentTarget.getBoundingClientRect();
          const width = login.width ?? 1440, height = login.height ?? 900;
          const x = Math.min(width - 1, Math.max(0, (event.clientX - box.left) / box.width * width));
          const y = Math.min(height - 1, Math.max(0, (event.clientY - box.top) / box.height * height));
          const start = pointer.current;
          pointer.current = undefined;
          void command(start && Math.hypot(x - start.x, y - start.y) > 5
            ? { type: 'drag', x: start.x, y: start.y, endX: x, endY: y }
            : { type: 'click', x, y });
        }} /> : <p role="status">{login?.status === 'failed' ? '登录会话不可用' : `正在打开${label}登录页…`}</p>}
    </div>
    {(error || login?.error) && <p className="error" role="alert">{error || login?.error}</p>}
    <footer>
      {login?.status === 'waiting' && <><button type="button" className="btn outline" disabled={busy} onClick={() => void command({ type: 'refresh' })}><RefreshCw size={16} />刷新二维码</button>
        <form onSubmit={event => { event.preventDefault(); if (text.trim() && !busy) { void command({ type: 'text', text }).then(() => setText('')); } }}>
          <input aria-label="登录页输入内容" placeholder="验证码 / 输入内容" maxLength={128} value={text} onChange={event => setText(event.target.value)} autoComplete="off" />
          <button className="icon-btn" type="submit" title="发送到登录页当前输入框" aria-label="发送登录输入" disabled={busy || !text.trim()}><Send size={16} /></button>
        </form></>}
      <button type="button" className="btn primary" onClick={onClose}>{login?.status === 'ready' ? '完成' : '收起'}</button>
    </footer>
  </dialog>, document.body);
}

export function BuyinBrowserLoginPanel({ role, api: injectedApi, kind = 'buyin' }: { role?: string | null; api?: BrowserLoginApi; kind?: 'buyin' | 'video' }) {
  const allowed = role === 'platform_admin';
  const label = kind === 'video' ? '原视频' : '百应';
  const clients = apiClient as typeof apiClient & { buyinBrowserLogin?: BrowserLoginApi; videoBrowserLogin?: BrowserLoginApi };
  const api = injectedApi ?? (kind === 'video' ? clients.videoBrowserLogin : clients.buyinBrowserLogin);
  const [login, setLogin] = useState<BuyinBrowserLogin>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(false);
  const actionPending = useRef(false);
  const sequence = useRef(0);
  useEffect(() => {
    if (!allowed || !api) return;
    alive.current = true;
    let pending = false;
    const load = async () => {
      if (pending || actionPending.current) return;
      pending = true;
      const attempt = sequence.current;
      try { const value = await api.get(); if (alive.current && attempt === sequence.current) { setLogin(value); setError(''); } }
      catch { if (alive.current && attempt === sequence.current) setError(`${label}登录状态读取失败，请重试`); }
      finally { pending = false; }
    };
    void load();
    const timer = setInterval(() => void load(), open ? 2000 : 15000);
    return () => { alive.current = false; sequence.current++; clearInterval(timer); };
  }, [allowed, api, open, label]);
  if (!allowed || !api) return null;
  const perform = async (action: () => Promise<BuyinBrowserLogin | void>) => {
    sequence.current++; actionPending.current = true; setBusy(true); setError('');
    try { const value = await action(); if (alive.current && value) setLogin(value); }
    catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : '百应登录操作失败'); }
    finally { sequence.current++; actionPending.current = false; if (alive.current) setBusy(false); }
  };
  const command = async (value: BuyinBrowserLoginCommand) => {
    if (!login) return;
    await perform(async () => { await api.command(login.id, value); });
  };
  const ready = login?.status === 'ready';
  return <section className="buyin-browser-login" aria-label={kind === 'video' ? '原视频登录' : '采集器百应登录'}>
    <span className={`status ${ready ? 'green' : ''}`}>{kind === 'video' ? ready ? '原视频已连接' : login?.status === 'waiting' ? '原视频待登录或验证' : '原视频未连接' : ready ? '采集账号已登录' : login?.status === 'waiting' ? '等待百应扫码' : '采集账号未登录'}</span>
    <button className="btn outline" type="button" disabled={busy || login?.busy} onClick={() => {
      setOpen(true);
      if (!login || ['disconnected', 'failed'].includes(login.status)) void perform(() => api.start());
    }}><LogIn size={16} />{ready ? `查看${kind === 'video' ? '原视频' : ''}登录` : `登录${label}`}</button>
    {login?.id && <button className="icon-btn" type="button" title={`退出${label}登录`} aria-label={`退出${label}登录`} disabled={busy || login.busy} onClick={() => void perform(() => api.cancel(login.id))}><LogOut size={16} /></button>}
    {error && !open && <span className="error" role="alert">{error}</span>}
    {open && <LoginDialog kind={kind} login={login} busy={busy} error={error} command={command} onClose={() => setOpen(false)} />}
  </section>;
}
