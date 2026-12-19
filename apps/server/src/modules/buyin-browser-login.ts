import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { FastifyInstance } from 'fastify';
import { HttpError, platformWorkspaceUser } from '../infrastructure/http.js';
import { buyinRuntimePath } from '../infrastructure/project-root.js';
import { ok } from '../types.js';
import { postgresBuyinBrowserBindings, type BuyinBrowserBinding, type BuyinBrowserBindingStore } from './buyin-browser-binding.js';
import { pluginBrowserEndpoint, buyinPluginDownloadsEnabled, dedicatedBrowserBusy } from './buyin-plugin-browser.js';

type LoginState = 'starting' | 'waiting' | 'ready' | 'failed';
type Command = { type: 'pointer'; phase: 'down' | 'move' | 'up' | 'cancel'; x: number; y: number } | { type: 'refresh' } | { type: 'challenge'; videoId: string } | { type: 'click'; x: number; y: number } | { type: 'drag'; x: number; y: number; endX: number; endY: number } | { type: 'text'; text: string };
type Message = { type: string; code?: string; requestId?: string; endpoint?: string; status?: string; image?: string; width?: number; height?: number };
type Driver = { send(command: Command | { type: 'close' }): void | Promise<void>; close(): Promise<void> };
export type BrowserLoginView = { id: string; status: LoginState | 'disconnected'; busy: boolean; dedicated?: true; expiresAt?: string; image?: string; width?: number; height?: number; error?: string };
type PluginSession = { binding: BuyinBrowserBinding; persisted: boolean; automatic: boolean };
type Session = {
  id: string; workspaceId: string; actorId: string; state: LoginState; endpoint?: string;
  image?: string; width?: number; height?: number; busy: boolean; expires: number;
  driver?: Driver; opening?: Promise<void>; error?: string; lastCommand: number; pointerDown?: boolean; lastMove?: number; pointerStarts?: number[];
  cdpRetryAt?: number;
  plugin?: PluginSession;
};

const READY_LIFETIME = 60 * 60_000;
const PLUGIN_PROBE_LIFETIME = 105_000;
const PLUGIN_CDP_RETRY_INTERVAL = 30_000;
const browserKey = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');

export async function startDriver(onMessage: (message: Message) => void, onExit: () => void, site: 'buyin' | 'douyin' = 'buyin', scriptPath = join(buyinRuntimePath(), 'scripts', 'buyin-browser-login.py')): Promise<Driver> {
  const endpoint = site === 'buyin' && buyinPluginDownloadsEnabled() ? pluginBrowserEndpoint() : undefined;
  const profile = await mkdtemp(join(tmpdir(), 'longdao-buyin-login-'));
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(process.env.BUYIN_COLLECTOR_PYTHON?.trim() || (process.platform === 'win32' ? 'py' : 'python3'),
      [scriptPath, '--profile', profile, '--site', site, ...(endpoint ? ['--cdp-url', endpoint] : [])],
      { windowsHide: true, shell: false, detached: process.platform !== 'win32', env: { ...process.env, PYTHONUTF8: '1' } });
  } catch (error) {
    await rm(profile, { recursive: true, force: true });
    throw error;
  }
  let settled = false;
  const pending = new Map<string, { finish(error?: Error): void }>();
  const closed = new Promise<void>(resolve => {
    const finish = () => { if (!settled) {
      settled = true;
      for (const request of pending.values()) request.finish(new Error('远程浏览器已关闭，请重新打开登录会话'));
      onExit(); resolve();
    } };
    child.once('error', finish);
    child.once('close', finish);
  });
  // Drain, but never retain browser output that might contain login secrets.
  child.stderr.resume();
  child.stdin.on('error', () => undefined);
  let bytes = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    for (const byte of chunk) {
      bytes = byte === 10 ? 0 : bytes + 1;
      if (bytes > 3_000_000) { child.kill(); break; }
    }
  });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => { try {
    const message: Message = JSON.parse(line);
    if (message.requestId && /^(interaction_ok|interaction_error)$/.test(message.type)) {
      pending.get(message.requestId)?.finish(message.type === 'interaction_error'
        ? new Error('远程浏览器未执行操作，请重试或重新打开登录会话') : undefined);
    } else onMessage(message);
  } catch { child.kill(); } });
  let closing: Promise<void> | undefined;
  const driver: Driver = {
    send(command) {
      if (settled || closing) throw new Error('远程浏览器已关闭，请重新打开登录会话');
      if (command.type !== 'pointer') { child.stdin.write(JSON.stringify(command) + '\n'); return; }
      const requestId = randomUUID();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.get(requestId)?.finish(new Error('远程浏览器响应较慢，已取消本次操作，请稍后重试'));
          // Preserve verification progress; release queued input once the driver resumes.
          if (!settled && !closing) child.stdin.write(JSON.stringify({ type: 'pointer', phase: 'cancel', x: 0, y: 0 }) + '\n');
        }, 4000);
        pending.set(requestId, { finish(error) {
          clearTimeout(timer); pending.delete(requestId);
          if (error) reject(error); else resolve();
        } });
        child.stdin.write(JSON.stringify({ ...command, requestId, expiresAt: Date.now() + 4000 }) + '\n', error => {
          if (error) pending.get(requestId)?.finish(new Error('远程浏览器输入连接已断开'));
        });
      });
    },
    close() {
      return closing ??= (async () => {
        if (!settled) child.stdin.end(JSON.stringify({ type: 'close' }) + '\n');
        const kill = setTimeout(() => {
          if (!child.pid || settled) return;
          if (process.platform === 'win32') {
            const terminator = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            terminator.on('error', () => { child.kill(); });
          } else {
            try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
          }
        }, 5000);
        kill.unref();
        await closed;
        clearTimeout(kill);
        lines.close();
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      })();
    },
  };
  return driver;
}

export class BuyinBrowserLogins {
  private sessions = new Map<string, Session>();
  private pluginSession?: Session;
  private pluginQueue: Promise<unknown> = Promise.resolve();
  private closing = false;
  private timer: ReturnType<typeof setInterval>;
  constructor(private driverFactory = startDriver, private now = Date.now, private site: 'buyin' | 'douyin' = 'buyin',
    private bindings: BuyinBrowserBindingStore = postgresBuyinBrowserBindings) {
    this.timer = setInterval(() => {
      void this.sweep().catch(() => undefined);
      if (this.pluginSession) void this.serializePlugin(() => this.expirePlugin()).catch(() => undefined);
    }, 15_000);
    this.timer.unref();
  }
  private pluginMode() { return this.site === 'buyin' && buyinPluginDownloadsEnabled(); }
  private collectorEnabled() { return process.env.BUYIN_COLLECTOR_ENABLED?.trim().toLowerCase() === 'true'; }
  private serializePlugin<T>(action: () => Promise<T>) {
    const result = this.pluginQueue.then(action);
    this.pluginQueue = result.catch(() => undefined);
    return result;
  }
  private key(workspaceId: string, actorId: string) { return `${workspaceId}:${actorId}`; }
  private view(session?: Session): BrowserLoginView {
    if (!session) return { id: '', status: 'disconnected', busy: false };
    return { id: session.id, status: session.state, busy: session.busy, expiresAt: new Date(session.expires).toISOString(),
      ...(session.plugin ? { dedicated: true } : {}),
      ...(session.state === 'waiting' && session.image ? { image: `data:image/jpeg;base64,${session.image}`, width: session.width, height: session.height } : {}),
      ...(session.error ? { error: session.error } : {}) };
  }
  async sweep() {
    await Promise.all([...this.sessions.values()].filter(s => !s.plugin && !s.busy && s.expires <= this.now()).map(s => this.remove(s)));
  }
  private async remove(session: Session) {
    const key = this.key(session.workspaceId, session.actorId);
    if (this.sessions.get(key) === session) this.sessions.delete(key);
    if (this.pluginSession === session) this.pluginSession = undefined;
    await this.closeDriver(session);
  }
  private async closeDriver(session: Session) {
    await session.opening;
    await session.driver?.close().catch(() => undefined);
    session.driver = undefined;
    session.image = undefined;
    session.endpoint = undefined;
  }
  private async expirePlugin() {
    const current = this.pluginSession;
    if (!current || current.busy || current.expires > this.now()) return;
    if (current.state === 'ready' || (!current.plugin!.persisted && current.state === 'failed')) return this.remove(current);
    // Keep a failed result visible; an expired login prompt must not start a new tab on every poll.
    if (current.state !== 'failed') {
      current.state = 'failed';
      current.error = '百应登录核验已超时，请重新连接';
      if (!current.plugin!.persisted) current.expires = this.now() + PLUGIN_PROBE_LIFETIME;
    }
    await this.closeDriver(current);
  }
  private async pluginLogin(workspaceId: string, actorId: string, explicit: boolean): Promise<BrowserLoginView> {
    return this.serializePlugin(async () => {
      if (dedicatedBrowserBusy('desktop')) {
        if (explicit) throw new HttpError(409, 'BUYIN_DESKTOP_ACTIVE', '请先关闭店透视登录窗口');
        const current = this.pluginSession;
        return this.view(current?.state === 'ready' && current.workspaceId === workspaceId && current.actorId === actorId ? current : undefined);
      }
      if (this.closing || !this.collectorEnabled()) {
        if (explicit) throw new HttpError(503, 'BUYIN_LOGIN_UNAVAILABLE', '百应登录服务当前不可用，请稍后重试');
        return this.view();
      }
      await this.expirePlugin();
      const binding = await this.bindings.get();
      const owns = (owner: { workspaceId: string; actorId: string }) => owner.workspaceId === workspaceId && owner.actorId === actorId;
      let current = this.pluginSession;
      if (current && (binding ? current.plugin!.binding.id !== binding.id : current.plugin!.persisted)) {
        await this.remove(current);
        current = undefined;
      }
      if ((binding && !owns(binding)) || (current && !owns(current))) {
        if (explicit) throw new HttpError(409, 'BUYIN_LOGIN_ALREADY_BOUND', '专用 Chrome 已由另一个账号或工作区连接，请先在原工作区断开百应连接');
        return this.view();
      }
      if (!binding && !current && !explicit) return this.view();
      let configuredKey: string | undefined;
      try { configuredKey = browserKey(pluginBrowserEndpoint()); } catch { /* Report a configuration error without exposing the address. */ }
      if (!configuredKey || (binding && binding.browserKey !== configuredKey)) {
        if (current) await this.remove(current);
        const error = configuredKey ? '专用 Chrome 配置已变更，请先断开旧连接，再重新连接百应' : '专用 Chrome 配置不可用，请联系运维检查';
        if (binding) return { id: binding.id, status: 'failed', busy: false, dedicated: true, error };
        throw new HttpError(503, 'BUYIN_LOGIN_BROWSER_UNAVAILABLE', error);
      }
      if (current && current.plugin!.binding.browserKey !== configuredKey) {
        await this.remove(current);
        current = undefined;
      }
      if (!current && !binding && !explicit) return this.view();
      if (current) {
        if (current.state !== 'failed' || current.busy) return this.view(current);
        if (!explicit && (!binding || (current.cdpRetryAt !== undefined
          ? this.now() < current.cdpRetryAt : current.plugin!.automatic))) return this.view(current);
        if (explicit && this.now() - current.lastCommand < 5000) throw new HttpError(429, 'BUYIN_LOGIN_RETRY_LIMIT', '请稍等几秒后重试登录');
        await this.remove(current);
      }
      if (this.closing) return this.view();
      return this.open(workspaceId, actorId, this.key(workspaceId, actorId), {
        binding: binding ?? { id: randomUUID(), workspaceId, actorId, browserKey: configuredKey },
        persisted: Boolean(binding), automatic: !explicit,
      });
    });
  }
  async get(workspaceId: string, actorId: string) {
    if (this.pluginMode()) return this.pluginLogin(workspaceId, actorId, false);
    await this.sweep();
    return this.view(this.sessions.get(this.key(workspaceId, actorId)));
  }
  async start(workspaceId: string, actorId: string): Promise<BrowserLoginView> {
    if (this.pluginMode()) return this.pluginLogin(workspaceId, actorId, true);
    await this.sweep();
    if (this.closing) throw new HttpError(503, 'BUYIN_LOGIN_UNAVAILABLE', '登录服务正在关闭，请稍后重试');
    const key = this.key(workspaceId, actorId);
    const current = this.sessions.get(key);
    if (current && current.state !== 'failed') return this.view(current);
    if (current && this.now() - current.lastCommand < 5000) throw new HttpError(429, 'BUYIN_LOGIN_RETRY_LIMIT', '请稍等几秒后重试登录');
    if (current) { await this.remove(current); return this.start(workspaceId, actorId); }
    if (this.sessions.size >= 5) throw new HttpError(429, 'BUYIN_LOGIN_LIMIT', '登录会话较多，请稍后重试');
    if (this.site === 'buyin' && !this.collectorEnabled()) throw new HttpError(503, 'BUYIN_COLLECTOR_DISABLED', '服务器采集器尚未启用');
    if (this.site === 'douyin' && process.env.ENABLE_VIDEO_DOWNLOADS === 'false') throw new HttpError(503, 'VIDEO_DOWNLOAD_DISABLED', '原视频下载服务尚未启用');
    return this.open(workspaceId, actorId, key);
  }
  private markReady(session: Session) {
    session.state = 'ready'; session.image = undefined; session.expires = this.now() + READY_LIFETIME;
    if (session.plugin) session.error = undefined;
  }
  private async confirmPlugin(session: Session, plugin: PluginSession) {
    const active = () => !this.closing && this.pluginSession === session && session.state !== 'failed' && session.expires > this.now();
    if (!active()) return;
    try {
      // Commit only inside the same queue as disconnect. A late driver event cannot recreate a deleted binding.
      const held = plugin.persisted ? (await this.bindings.get())?.id === plugin.binding.id : await this.bindings.insert(plugin.binding);
      if (!held) throw new Error('Binding changed');
      plugin.persisted = true;
      if (active()) this.markReady(session);
    } catch {
      if (active()) {
        session.state = 'failed'; session.image = undefined;
        session.error = '未能确认百应连接归属，请重新连接';
        await this.closeDriver(session);
      }
    }
  }
  private open(workspaceId: string, actorId: string, key: string, plugin?: PluginSession): BrowserLoginView {
    const session: Session = { id: randomUUID(), workspaceId, actorId, state: 'starting', busy: false,
      expires: this.now() + (plugin ? PLUGIN_PROBE_LIFETIME : 10 * 60_000), lastCommand: this.now() - 250, plugin };
    this.sessions.set(key, session);
    if (plugin) this.pluginSession = session;
    let confirming = false;
    session.opening = this.driverFactory(message => {
      if (this.sessions.get(key) !== session) return;
      if (session.state === 'failed') return;
      if (message.type === 'endpoint') {
        try {
          const endpoint = pluginBrowserEndpoint({ BUYIN_COLLECTOR_CDP_URL: message.endpoint });
          if (!plugin || browserKey(endpoint) === plugin.binding.browserKey) session.endpoint = endpoint;
        } catch { /* Ignore invalid driver addresses without retaining browser output. */ }
      }
      if (message.type === 'state' && message.status === 'waiting' && session.state !== 'ready' && !confirming) {
        if (plugin && session.state === 'starting') session.expires = this.now() + 10 * 60_000;
        session.state = 'waiting';
        if (typeof message.image === 'string' && message.image.length <= 2_800_000 && /^[A-Za-z0-9+/=]+$/.test(message.image)) {
          session.image = message.image; session.width = 1440; session.height = 900;
        }
      }
      if (message.type === 'state' && message.status === 'ready' && session.endpoint) {
        if (!plugin) this.markReady(session);
        else if (!confirming) {
          confirming = true;
          session.state = 'starting'; session.image = undefined;
          void this.serializePlugin(() => this.confirmPlugin(session, plugin));
        }
      }
      if (message.type === 'error') {
        const reasons: Record<string, string> = {
          BUYIN_LOGIN_PAGE_UNAVAILABLE: '抖音或百应登录页加载失败，请重新连接',
          BUYIN_LOGIN_HOST_UNSUPPORTED: '登录页跳转到了尚未支持的地址，请联系运维检查登录跳转',
          BUYIN_LOGIN_BROWSER_CLOSED: '登录浏览器窗口已关闭，请重新连接',
          BUYIN_LOGIN_CHROME_DISCONNECTED: '未连接到本机专用 Chrome，请启动专用 Chrome 后重试',
        };
        session.state = 'failed'; session.image = undefined;
        session.cdpRetryAt = plugin?.persisted && message.code === 'BUYIN_LOGIN_CHROME_DISCONNECTED'
          ? this.now() + PLUGIN_CDP_RETRY_INTERVAL : undefined;
        session.error = reasons[message.code ?? ''] ?? '登录浏览器不可用，请重新连接；若持续失败，请联系运维检查 Chrome 和采集环境';
      }
      if (message.type === 'interaction_error') {
        session.pointerDown = false;
        session.error = '远程操作执行失败，请重新操作；若持续失败，请重新打开登录会话';
      }
      if (message.type === 'interaction_ok') session.error = undefined;
    }, () => {
      if (this.sessions.get(key) === session) { session.state = 'failed'; session.image = undefined; session.error ??= '登录会话已关闭，请重新连接'; }
    }).then(driver => { session.driver = driver; }).catch(() => {
      session.state = 'failed'; session.error = '无法启动登录浏览器，请检查服务器浏览器环境';
    });
    return this.view(session);
  }
  async command(workspaceId: string, actorId: string, id: string, command: Command) {
    await this.sweep();
    if (this.pluginMode() && dedicatedBrowserBusy('desktop')) throw new HttpError(409, 'BUYIN_DESKTOP_ACTIVE', '请先关闭店透视登录窗口');
    const session = this.sessions.get(this.key(workspaceId, actorId));
    if (!session || session.id !== id) throw new HttpError(409, 'BUYIN_LOGIN_CHANGED', '登录会话已变化，请重新打开');
    if (!session.driver) throw new HttpError(409, 'BUYIN_LOGIN_NOT_WAITING', '登录浏览器尚未就绪');
    const sendPointer = async (value: Extract<Command, { type: 'pointer' }>) => {
      try {
        await session.driver!.send(value);
        session.error = undefined;
      } catch (error) {
        session.pointerDown = false;
        session.error = error instanceof Error ? error.message : '远程操作执行失败';
        throw new HttpError(503, 'BUYIN_LOGIN_INPUT_FAILED', session.error);
      }
    };
    // Releasing input must remain possible even after a state transition.
    if (command.type === 'pointer' && (command.phase === 'up' || command.phase === 'cancel')) {
      session.pointerDown = false;
      await sendPointer(command);
      return { accepted: true };
    }
    if (session.busy || session.state !== 'waiting') throw new HttpError(409, 'BUYIN_LOGIN_NOT_WAITING', '当前登录会话不可操作');
    if (command.type === 'pointer') {
      if (command.phase === 'move') {
        if (!session.pointerDown) throw new HttpError(409, 'BUYIN_LOGIN_POINTER_RELEASED', '远程拖动已结束，请重新按下');
        // Drop excess intermediate moves without cancelling the held gesture.
        // The unthrottled up command always supplies the final coordinates.
        if (this.now() - (session.lastMove ?? -Infinity) < 20) return { accepted: true };
        session.lastMove = this.now();
      } else {
        const now = this.now();
        session.pointerStarts = (session.pointerStarts ?? []).filter(start => now - start < 1000);
        if (session.pointerStarts.length >= 20) throw new HttpError(429, 'BUYIN_LOGIN_RATE_LIMIT', '操作过快，请稍后重试');
        session.pointerStarts.push(now);
        // A lost browser pointer-up must not permanently lock the next gesture.
        if (session.pointerDown) {
          session.pointerDown = false;
          await sendPointer({ type: 'pointer', phase: 'cancel', x: 0, y: 0 });
        }
        session.lastCommand = now;
        session.lastMove = undefined;
        session.pointerDown = true;
      }
      await sendPointer(command);
      return { accepted: true };
    }
    if (session.pointerDown) throw new HttpError(409, 'BUYIN_LOGIN_POINTER_ACTIVE', '请先结束当前拖动');
    if (this.now() - session.lastCommand < 250) throw new HttpError(429, 'BUYIN_LOGIN_RATE_LIMIT', '操作过快，请稍后重试');
    session.lastCommand = this.now();
    session.driver?.send(command);
    return { accepted: true };
  }
  async cancel(workspaceId: string, actorId: string, id: string) {
    if (this.pluginMode()) return this.serializePlugin(async () => {
      if (dedicatedBrowserBusy('desktop')) throw new HttpError(409, 'BUYIN_DESKTOP_ACTIVE', '请先关闭店透视登录窗口');
      const session = this.pluginSession;
      const current = session?.workspaceId === workspaceId && session.actorId === actorId ? session : undefined;
      const stored = await this.bindings.get();
      const binding = stored?.workspaceId === workspaceId && stored.actorId === actorId ? stored : undefined;
      if (!current && !binding) return this.view();
      if (id !== (current?.id ?? binding!.id)) throw new HttpError(409, 'BUYIN_LOGIN_CHANGED', '登录会话已变化');
      if (current?.busy) throw new HttpError(409, 'BUYIN_LOGIN_IN_USE', '请先暂停或结束采集任务，再断开连接');
      if (binding && (!current || current.plugin!.binding.id === binding.id)) await this.bindings.delete(binding);
      if (current) await this.remove(current);
      return this.view();
    });
    const key = this.key(workspaceId, actorId);
    const session = this.sessions.get(key);
    if (!session) return this.view();
    if (session.id !== id) throw new HttpError(409, 'BUYIN_LOGIN_CHANGED', '登录会话已变化');
    if (session.busy) throw new HttpError(409, 'BUYIN_LOGIN_IN_USE', '请先暂停或结束采集任务，再退出登录');
    await this.remove(session);
    return this.view();
  }
  async checkDesktopBinding(workspaceId: string, actorId: string, endpoint: string, expectedId?: string) {
    const binding = await this.bindings.get();
    if (!binding || binding.workspaceId !== workspaceId || binding.actorId !== actorId
      || binding.browserKey !== browserKey(endpoint) || (expectedId && binding.id !== expectedId)) {
      throw new HttpError(409, 'BUYIN_DESKTOP_BINDING_REQUIRED', '请先用当前账号和工作区连接这台专用浏览器的百应账号');
    }
    return binding.id;
  }
  prepareDesktop(workspaceId: string, actorId: string, endpoint: string) {
    return this.serializePlugin(async () => {
      const id = await this.checkDesktopBinding(workspaceId, actorId, endpoint);
      // A pending probe may redirect its tab while the administrator is using the desktop.
      const current = this.pluginSession;
      if (current && current.state !== 'ready') await this.remove(current);
      return id;
    });
  }
  async invalidate(workspaceId: string, actorId: string | null) {
    if (!actorId) return;
    const key = this.key(workspaceId, actorId);
    if (this.pluginMode()) return this.serializePlugin(async () => {
      const session = this.sessions.get(key);
      if (!session || session.busy) return;
      session.state = 'failed'; session.error = '百应登录需要重新核验';
      await this.closeDriver(session);
    });
    const session = this.sessions.get(key);
    if (session?.busy) return;
    if (session) await this.remove(session);
  }
  acquire(workspaceId: string, actorId: string | null) {
    const session = actorId ? this.sessions.get(this.key(workspaceId, actorId)) : undefined;
    if (!session || session.expires <= this.now() || session.state !== 'ready' || !session.endpoint) {
      throw new Error('BUYIN_BROWSER_LOGIN_REQUIRED');
    }
    if (session.busy) throw new Error('百应登录会话正在执行其他采集任务。');
    session.busy = true;
    return { endpoint: session.endpoint, release: () => { session.busy = false; session.expires = this.now() + READY_LIFETIME; } };
  }
  available() {
    return [...this.sessions.values()].filter(s => s.state === 'ready' && !s.busy && s.expires > this.now())
      .map(s => ({workspaceId: s.workspaceId, actorId: s.actorId}));
  }
  requireInteraction(workspaceId: string, actorId: string, videoId: string) {
    const session = this.sessions.get(this.key(workspaceId, actorId));
    if (!session || !/^\d+$/.test(videoId)) return;
    session.state = 'waiting'; session.image = undefined; session.expires = this.now() + 10 * 60_000;
    session.driver?.send({type: 'challenge', videoId});
  }
  async close() {
    this.closing = true;
    clearInterval(this.timer);
    await this.serializePlugin(async () => { if (this.pluginSession) await this.remove(this.pluginSession); });
    await Promise.all([...this.sessions.values()].map(s => this.remove(s)));
  }
}

export const buyinBrowserLogins = new BuyinBrowserLogins();
export const videoBrowserLogins = new BuyinBrowserLogins((message, exit) => startDriver(message, exit, 'douyin'), Date.now, 'douyin');

export async function registerBuyinBrowserLoginRoutes(app: FastifyInstance, manager = buyinBrowserLogins, prefix = '/api/v1/buyin-browser-login') {
  app.addHook('onClose', async () => { await manager.close(); });
  app.get(prefix, async (request, reply) => {
    const user = await platformWorkspaceUser(request);
    reply.header('Cache-Control', 'private, no-store').header('Referrer-Policy', 'no-referrer');
    return ok(request, await manager.get(user.workspaceId, user.id));
  });
  app.post(prefix, async (request, reply) => {
    const user = await platformWorkspaceUser(request);
    reply.header('Cache-Control', 'private, no-store');
    return ok(request, await manager.start(user.workspaceId, user.id));
  });
  app.post<{ Body: Command & { id: string } }>(`${prefix}/command`, {
    // Fastify removes additional properties while trying each oneOf branch.
    // propertyNames rejects unknown fields without deleting another branch's input.
    schema: { body: { oneOf: [
      { type: 'object', propertyNames: { enum: ['id', 'type', 'phase', 'x', 'y'] }, required: ['id', 'type', 'phase', 'x', 'y'], properties: { id: { type: 'string', format: 'uuid' }, type: { const: 'pointer' }, phase: { enum: ['down', 'move', 'up', 'cancel'] }, x: { type: 'number', minimum: 0, exclusiveMaximum: 1440 }, y: { type: 'number', minimum: 0, exclusiveMaximum: 900 } } },
      { type: 'object', propertyNames: { enum: ['id', 'type'] }, required: ['id', 'type'], properties: { id: { type: 'string', format: 'uuid' }, type: { const: 'refresh' } } },
      { type: 'object', propertyNames: { enum: ['id', 'type', 'x', 'y'] }, required: ['id', 'type', 'x', 'y'], properties: { id: { type: 'string', format: 'uuid' }, type: { const: 'click' }, x: { type: 'number', minimum: 0, exclusiveMaximum: 1440 }, y: { type: 'number', minimum: 0, exclusiveMaximum: 900 } } },
      { type: 'object', propertyNames: { enum: ['id', 'type', 'text'] }, required: ['id', 'type', 'text'], properties: { id: { type: 'string', format: 'uuid' }, type: { const: 'text' }, text: { type: 'string', minLength: 1, maxLength: 128 } } },
      { type: 'object', propertyNames: { enum: ['id', 'type', 'x', 'y', 'endX', 'endY'] }, required: ['id', 'type', 'x', 'y', 'endX', 'endY'], properties: { id: { type: 'string', format: 'uuid' }, type: { const: 'drag' }, x: { type: 'number', minimum: 0, exclusiveMaximum: 1440 }, y: { type: 'number', minimum: 0, exclusiveMaximum: 900 }, endX: { type: 'number', minimum: 0, exclusiveMaximum: 1440 }, endY: { type: 'number', minimum: 0, exclusiveMaximum: 900 } } },
    ] } },
  }, async (request, reply) => {
    const user = await platformWorkspaceUser(request);
    reply.header('Cache-Control', 'private, no-store');
    return ok(request, await manager.command(user.workspaceId, user.id, request.body.id, request.body));
  });
  app.delete<{ Querystring: { id: string } }>(prefix, {
    schema: { querystring: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } },
  }, async (request, reply) => {
    const user = await platformWorkspaceUser(request);
    reply.header('Cache-Control', 'private, no-store');
    return ok(request, await manager.cancel(user.workspaceId, user.id, request.query.id));
  });
}
