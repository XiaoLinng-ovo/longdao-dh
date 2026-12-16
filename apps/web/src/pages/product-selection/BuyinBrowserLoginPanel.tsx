import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LogIn, LogOut, RefreshCw, Send, X } from 'lucide-react';
import type { BuyinBrowserLogin, BuyinBrowserLoginCommand } from '../../features/workspace/types';
import { apiClient } from '../../services/api-client';
import { createPointerRelay, remotePoint } from './remote-pointer';
import './buyin-browser-login.css';

function accessFailure(cause: unknown) {
  const status = (cause as {status?:number} | null)?.status;
  return status === 401 || status === 403;
}
function accessMessage(cause: unknown) {
  const value=cause as {status?:number;code?:string} | null;
  if(value?.status===401)return '本系统登录已过期，请重新登录本系统后继续';
  if(value?.code==='WORKSPACE_ACCESS_DENIED')return '当前没有可用的企业上下文，请选择有访问权限的企业后继续';
  return '当前账号无权使用此登录功能，仅平台管理员可操作';
}

export type BrowserLoginApi = {
  get(): Promise<BuyinBrowserLogin>;
  start(): Promise<BuyinBrowserLogin>;
  command(id: string, command: BuyinBrowserLoginCommand): Promise<{ accepted: boolean }>;
  cancel(id: string): Promise<BuyinBrowserLogin>;
};

async function loginRequest<T>(request: Promise<T>, timeoutMs = 15000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('登录服务响应超时，请重试连接')), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

function LoginDialog({ login, busy, error, blocked, onClose, onRetry, command, kind = 'buyin' }: {
  login?: BuyinBrowserLogin; busy: boolean; error: string; onClose(): void; onRetry(): void;
  blocked: boolean;
  kind?: 'buyin' | 'video';
  command(value: BuyinBrowserLoginCommand): Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = kind === 'video' ? '原视频' : '百应';
  const screen = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const [stalled, setStalled] = useState(false);
  const pointer = useRef<number | undefined>(undefined);
  const send = useRef(command);
  send.current = command;
  const [relay] = useState(() => createPointerRelay(value => send.current(value)));
  useEffect(() => {
    const release = () => { pointer.current = undefined; relay.cancel(); };
    window.addEventListener('blur', release);
    return () => { window.removeEventListener('blur', release); release(); };
  }, [relay]);
  useEffect(() => {
    const node = dialog.current;
    if (node?.showModal) node.showModal(); else node?.setAttribute('open', '');
    return () => { node?.close?.(); };
  }, []);
  const hasImage = Boolean(login?.image);
  useEffect(() => {
    setStalled(false);
    if (hasImage || login?.status === 'ready' || login?.status === 'failed' || login?.status === 'disconnected') return;
    const timer = setTimeout(() => setStalled(true), login?.dedicated ? 110000 : 30000);
    return () => clearTimeout(timer);
  }, [hasImage, login?.status, login?.dedicated, busy]);
  const unavailable = Boolean(error || login?.error || stalled || login?.status === 'failed' || login?.status === 'disconnected');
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
          if (parent && !parent.dataset.aligned) {
            parent.scrollLeft = parent.scrollWidth - parent.clientWidth;
            parent.dataset.aligned = 'true';
          }
        }} onPointerDown={event => {
          if (busy || event.button !== 0 || pointer.current !== undefined) return;
          const point = remotePoint(event.currentTarget.getBoundingClientRect(), login.width ?? 1440, login.height ?? 900, event.clientX, event.clientY);
          if (!point) return;
          event.preventDefault();
          pointer.current = event.pointerId;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          relay.input('down', point);
        }} onPointerMove={event => {
          if (pointer.current !== event.pointerId) return;
          const point = remotePoint(event.currentTarget.getBoundingClientRect(), login.width ?? 1440, login.height ?? 900, event.clientX, event.clientY, true);
          if (point) relay.input('move', point);
        }} onPointerCancel={() => { pointer.current = undefined; relay.cancel(); }}
        onLostPointerCapture={() => { pointer.current = undefined; relay.cancel(); }} onPointerUp={event => {
          if (pointer.current !== event.pointerId) return;
          const point = remotePoint(event.currentTarget.getBoundingClientRect(), login.width ?? 1440, login.height ?? 900, event.clientX, event.clientY, true);
          pointer.current = undefined;
          if (point) relay.input('up', point); else relay.cancel();
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }} /> : <p role="status">{blocked ? '登录访问已停止' : unavailable ? '登录页面暂不可用，请重试连接' : `正在打开${label}登录页…`}</p>}
    </div>
    {(error || login?.error) && <p className="error" role="alert">{error || login?.error}</p>}
    {stalled && !error && !login?.error && <p className="error" role="alert">登录页面加载超时，请重新连接</p>}
    <footer>
      {unavailable && !blocked && <button type="button" className="btn outline" disabled={busy} onClick={onRetry}><RefreshCw size={16} />重新连接</button>}
      {login?.status === 'waiting' && !blocked && <><button type="button" className="btn outline" disabled={busy} onClick={() => void command({ type: 'refresh' })}><RefreshCw size={16} />刷新二维码</button>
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
  const statusReadError = `${label}登录状态读取失败，请重试`;
  const clients = apiClient as typeof apiClient & { buyinBrowserLogin?: BrowserLoginApi; videoBrowserLogin?: BrowserLoginApi };
  const api = injectedApi ?? (kind === 'video' ? clients.videoBrowserLogin : clients.buyinBrowserLogin);
  const [login, setLogin] = useState<BuyinBrowserLogin>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const checkingBuyin = kind === 'buyin' && login?.status === 'starting';
  const alive = useRef(false);
  const actionPending = useRef(false);
  const sequence = useRef(0);
  const blocked = useRef(false);
  const scope = useRef(0);
  useEffect(() => {
    alive.current = allowed && Boolean(api);
    blocked.current = false;
    actionPending.current = false;
    setLogin(undefined); setOpen(false); setBusy(false); setError('');
    return () => { alive.current = false; scope.current++; sequence.current++; };
  }, [allowed, api, label]);
  useEffect(() => {
    if (!allowed || !api) return;
    let pending = false;
    const load = async () => {
      if (pending || actionPending.current || blocked.current) return;
      pending = true;
      const attempt = sequence.current;
      try { const value = await loginRequest(api.get()); if (alive.current && !blocked.current && attempt === sequence.current) {
        setLogin(value);
        setError(current => current === statusReadError ? '' : current);
      } }
      catch (cause) { if (alive.current && attempt === sequence.current && (!blocked.current || accessFailure(cause))) {
        blocked.current=accessFailure(cause);
        if(blocked.current)setLogin(undefined);
        setError(blocked.current?accessMessage(cause):statusReadError);
      } }
      finally { pending = false; }
    };
    void load();
    const timer = setInterval(() => void load(), open ? 400 : checkingBuyin ? 1000 : 15000);
    return () => { sequence.current++; clearInterval(timer); };
  }, [allowed, api, open, statusReadError, checkingBuyin]);
  if (!allowed || !api) return null;
  const perform = async (action: () => Promise<BuyinBrowserLogin | void>) => {
    if (actionPending.current || blocked.current) return;
    const actionScope = scope.current;
    sequence.current++; actionPending.current = true; setBusy(true); setError('');
    try { const value = await loginRequest(action(), 45000); if (alive.current && actionScope === scope.current && !blocked.current && value) setLogin(value); }
    catch (cause) { if (alive.current && actionScope === scope.current && (!blocked.current || accessFailure(cause))) {
      blocked.current=accessFailure(cause);
      if(blocked.current)setLogin(undefined);
      setError(blocked.current?accessMessage(cause):cause instanceof Error ? cause.message : `${label}登录操作失败`);
    } }
    finally { if (actionScope === scope.current) { sequence.current++; actionPending.current = false; if (alive.current) setBusy(false); } }
  };
  const reconnect = () => perform(async () => {
    // A failed poll does not mean the browser session was lost. Preserve live verification.
    const current = await loginRequest(api.get());
    if (current.status === 'ready' || current.status === 'waiting' && current.image) return current;
    // Retrying a dedicated Chrome probe is not an explicit detach.
    if (!current.dedicated && current.id && current.status !== 'failed' && current.status !== 'disconnected') await loginRequest(api.cancel(current.id));
    return loginRequest(api.start());
  });
  const command = async (value: BuyinBrowserLoginCommand) => {
    if (!login || blocked.current) return;
    if (value.type === 'pointer') {
      const commandScope = scope.current;
      try {
        const result = await api.command(login.id, value);
        if (!result.accepted) throw new Error('远程操作未被接收，请重试');
        if (alive.current && commandScope === scope.current && !blocked.current && (value.phase === 'down' || value.phase === 'move')) setError('');
      } catch (cause) {
        if (alive.current && commandScope === scope.current && (!blocked.current || accessFailure(cause))) {
          blocked.current=accessFailure(cause);
          if(blocked.current)setLogin(undefined);
          setError(blocked.current?accessMessage(cause):cause instanceof Error ? cause.message : '远程操作失败，请重试');
        }
        throw cause;
      }
      return;
    }
    await perform(async () => { await api.command(login.id, value); });
  };
  const dedicatedUnavailable = login?.dedicated && error === statusReadError;
  const ready = login?.status === 'ready' && !dedicatedUnavailable;
  const buyinStatus = blocked.current || dedicatedUnavailable ? '百应状态不可用'
    : ready ? '采集账号已登录'
    : login?.status === 'waiting' ? '百应待登录或验证'
    : login?.status === 'failed' ? '百应连接异常'
    : error && !login ? '百应状态不可用'
    : !login || login.status === 'starting' ? '正在检查百应登录'
    : '百应登录未连接';
  const disconnectLabel = login?.dedicated ? '断开百应连接' : `退出${label}登录`;
  const panelError = error || (login?.dedicated && login.status === 'failed' ? login.error : undefined);
  return <section className="buyin-browser-login" aria-label={kind === 'video' ? '原视频登录' : '采集器百应登录'}>
    <span className={`status ${ready ? 'green' : ''}`} aria-live={kind === 'buyin' ? 'polite' : undefined}>{kind === 'video' ? ready ? '原视频已连接' : login?.status === 'waiting' ? '原视频待登录或验证' : '原视频未连接' : buyinStatus}</span>
    <button className="btn outline" type="button" disabled={busy || login?.busy} onClick={() => {
      setOpen(true);
      if (!login || ['disconnected', 'failed'].includes(login.status)) void perform(() => api.start());
    }}><LogIn size={16} />{ready ? `查看${kind === 'video' ? '原视频' : ''}登录` : `登录${label}`}</button>
    {login?.id && <button className="icon-btn" type="button" title={disconnectLabel} aria-label={disconnectLabel} disabled={busy || login.busy} onClick={() => void perform(() => api.cancel(login.id))}><LogOut size={16} /></button>}
    {panelError && !open && <span className="error" role="alert">{panelError}</span>}
    {open && <LoginDialog key={login?.id || 'starting'} kind={kind} login={dedicatedUnavailable ? undefined : login} busy={busy} blocked={blocked.current} error={error} command={command} onClose={() => setOpen(false)} onRetry={() => void reconnect()} />}
  </section>;
}
