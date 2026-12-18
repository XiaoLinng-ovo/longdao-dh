import { createHash, randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import websocket from '@fastify/websocket';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { HttpError, idParams, platformWorkspaceUser } from '../infrastructure/http.js';
import { hasSessionCookie, readSessionToken } from '../infrastructure/session.js';
import { ok } from '../types.js';
import { buyinBrowserLogins } from './buyin-browser-login.js';
import { acquireDedicatedBrowser, buyinPluginDownloadsEnabled, pluginBrowserEndpoint } from './buyin-plugin-browser.js';
import { recordMonitor } from '../infrastructure/platform-monitor.js';

const prefix = '/api/v1/buyin-plugin-desktop';
const maxBuffer = 1024 * 1024;
const unavailable = () => new HttpError(503, 'BUYIN_DESKTOP_UNAVAILABLE', '店透视远程登录尚未启用或专用浏览器配置不完整，请联系运维');
const changed = () => new HttpError(409, 'BUYIN_DESKTOP_CHANGED', '远程操作会话已结束，请重新连接');
type Owner = { actorId: string; workspaceId: string; sessionDigest: string };
type Lease = Owner & { id: string; bindingId: string; endpoint: string; port: number; expires: number;
  requestId: string;
  diagnosticsReported?: boolean;
  timer: ReturnType<typeof setTimeout>; release: () => void; disconnect?: () => void };

async function desktopOwner(request: FastifyRequest): Promise<Owner> {
  if (!hasSessionCookie(request)) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录管理员后台');
  const user = await platformWorkspaceUser(request);
  return { actorId: user.id, workspaceId: user.workspaceId,
    sessionDigest: createHash('sha256').update(readSessionToken(request)!).digest('hex') };
}

function desktopTarget() {
  const value = process.env.BUYIN_PLUGIN_DESKTOP_VNC_PORT?.trim() ?? '';
  const port = Number(value);
  if (!/^[1-9]\d{0,4}$/.test(value) || port > 65535 || !buyinPluginDownloadsEnabled()
    || process.env.BUYIN_COLLECTOR_ENABLED?.trim().toLowerCase() !== 'true') throw unavailable();
  try { return { port, endpoint: pluginBrowserEndpoint() }; } catch { throw unavailable(); }
}

export async function registerBuyinPluginDesktop(app: FastifyInstance, {
  originAllowed, authorize = desktopOwner, bindings = buyinBrowserLogins, lifetimeMs = 15 * 60_000,
  attachMs = 12_000, recheckMs = 10_000,
}: {
  originAllowed: (origin: string) => boolean;
  authorize?: typeof desktopOwner;
  bindings?: Pick<typeof buyinBrowserLogins, 'prepareDesktop' | 'checkDesktopBinding'>;
  lifetimeMs?: number; attachMs?: number; recheckMs?: number;
}) {
  let lease: Lease | undefined;
  let closing = false;

  const log = (current: Lease, code: string, severity: 'info' | 'warning' | 'error' = 'info') => recordMonitor({
    category:'browser',module:'buyin-plugin-desktop',stage:'remote-desktop',code,severity,sessionId:current.id,requestId:current.requestId,
  });
  function end(current: Lease, code: string, severity: 'info' | 'warning' | 'error' = 'info') {
    if (lease !== current) return;
    lease = undefined;
    clearTimeout(current.timer);
    current.disconnect?.();
    current.release();
    log(current,code,severity);
  }

  function requireOrigin(request: FastifyRequest) {
    const origin = request.headers.origin;
    const fetchSite = request.headers['sec-fetch-site'];
    if (!origin || !originAllowed(origin) || (fetchSite && fetchSite !== 'same-origin')) throw new HttpError(403, 'ORIGIN_DENIED');
  }

  function requireLease(id: string, owner: Owner) {
    const current = lease;
    if (!current || current.id !== id || current.actorId !== owner.actorId || current.workspaceId !== owner.workspaceId
      || current.sessionDigest !== owner.sessionDigest) throw changed();
    if (Date.now() >= current.expires) { end(current,'DESKTOP_LEASE_EXPIRED'); throw changed(); }
    return current;
  }

  await app.register(websocket, {
    options: { maxPayload: 64 * 1024, perMessageDeflate: false },
    preClose(done) {
      closing = true;
      if (lease) end(lease,'DESKTOP_SERVER_SHUTDOWN');
      for (const client of this.websocketServer.clients) client.terminate();
      this.websocketServer.close(done);
    },
  });

  app.post(prefix, { preHandler: async (request) => requireOrigin(request) }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const owner = await authorize(request);
    if (closing) throw unavailable();
    const target = desktopTarget();
    const release = acquireDedicatedBrowser('desktop');
    if (!release) throw new HttpError(409, 'BUYIN_DESKTOP_BUSY', '专用浏览器正在采集或已被接管，请结束当前操作后重试');
    try {
      const bindingId = await bindings.prepareDesktop(owner.workspaceId, owner.actorId, target.endpoint);
      if (closing) throw unavailable();
      const current: Lease = { ...owner, ...target, bindingId, id: randomUUID(), expires: Date.now() + lifetimeMs,
        requestId:request.requestId,release, timer: setTimeout(() => end(current,'DESKTOP_ATTACH_TIMEOUT','warning'), Math.min(attachMs, lifetimeMs)).unref() };
      lease = current;
      log(current,'DESKTOP_LEASE_OPENED');
      return ok(request, { id: current.id, expiresAt: new Date(current.expires).toISOString() });
    } catch (cause) { release(); throw cause; }
  });

  app.post<{ Params: { id: string } }>(`${prefix}/:id/close`, { preHandler: async (request) => requireOrigin(request), schema: { params: idParams } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    end(requireLease(request.params.id, await authorize(request)),'DESKTOP_CLOSED_BY_USER');
    return ok(request, { closed: true });
  });

  app.post<{Params:{id:string};Body:{state:string;framebufferWidth?:number;framebufferHeight?:number;displayWidth?:number;displayHeight?:number;viewportWidth?:number;viewportHeight?:number}}>(`${prefix}/:id/diagnostics`,{
    preHandler:async request=>requireOrigin(request),schema:{params:idParams,body:{type:'object',additionalProperties:false,required:['state'],properties:{
      state:{type:'string',enum:['connected','connect-timeout','credentials-required']},
      ...Object.fromEntries(['framebufferWidth','framebufferHeight','displayWidth','displayHeight','viewportWidth','viewportHeight'].map(key=>[key,{type:'integer',minimum:0,maximum:32768}]))
    }}}
  },async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const current=requireLease(request.params.id,await authorize(request));
    if(!current.diagnosticsReported){
      current.diagnosticsReported=true;
      const state=request.body.state;
      recordMonitor({category:'browser',module:'buyin-plugin-desktop',stage:'remote-framebuffer',sessionId:current.id,requestId:current.requestId,
        code:state==='connected'?'DESKTOP_FRAMEBUFFER_READY':state==='credentials-required'?'DESKTOP_VNC_CREDENTIALS_REQUIRED':'DESKTOP_CLIENT_CONNECT_TIMEOUT',
        severity:state==='connected'?'info':'error',details:request.body});
    }
    return ok(request,{recorded:true});
  });

  const approved = new WeakMap<FastifyRequest, Lease>();
  app.get<{ Params: { id: string } }>(`${prefix}/:id/socket`, {
    websocket: true, schema: { params: idParams },
    preHandler: async (request) => {
      requireOrigin(request);
      const owner = await authorize(request);
      const current = requireLease(request.params.id, owner);
      if (current.disconnect) throw changed();
      await bindings.checkDesktopBinding(owner.workspaceId, owner.actorId, current.endpoint, current.bindingId);
      if (requireLease(request.params.id, owner) !== current || current.disconnect) throw changed();
      approved.set(request, current);
    },
  }, (socket: WebSocket, request) => {
    const current = approved.get(request);
    if (!current || lease !== current || current.disconnect) { socket.terminate(); return; }
    clearTimeout(current.timer);
    log(current,'DESKTOP_SOCKET_ATTACHED');
    current.timer = setTimeout(() => end(current,'DESKTOP_LEASE_EXPIRED'), Math.max(0, current.expires - Date.now())).unref();
    const upstream = createConnection({ host: '127.0.0.1', port: current.port });
    const connectTimeout = setTimeout(() => end(current,'DESKTOP_VNC_TIMEOUT','error'), 5000).unref();
    upstream.once('connect', () => {clearTimeout(connectTimeout);if(lease===current)log(current,'DESKTOP_VNC_CONNECTED');});
    let checking = false;
    let alive = true;
    const recheck = setInterval(async () => {
      if (!alive || checking) { end(current,checking?'DESKTOP_RECHECK_TIMEOUT':'DESKTOP_HEARTBEAT_TIMEOUT','warning'); return; }
      checking = true;
      alive = false;
      try {
        socket.ping();
        requireOrigin(request);
        requireLease(current.id, await authorize(request));
        await bindings.checkDesktopBinding(current.workspaceId, current.actorId, current.endpoint, current.bindingId);
      } catch { end(current,'DESKTOP_BINDING_OR_SESSION_CHANGED','warning'); }
      finally { checking = false; }
    }, recheckMs).unref();
    current.disconnect = () => {
      clearInterval(recheck);
      clearTimeout(connectTimeout);
      upstream.destroy();
      socket.terminate();
    };
    socket.on('pong', () => { alive = true; });
    socket.on('close', (code) => end(current,code===1000?'DESKTOP_CLIENT_DISCONNECTED':'DESKTOP_SOCKET_DISCONNECTED',code===1000?'info':'warning'));
    socket.on('error', () => end(current,'DESKTOP_SOCKET_ERROR','error'));
    upstream.on('close', () => end(current,'DESKTOP_VNC_DISCONNECTED','warning'));
    upstream.on('error', () => end(current,'DESKTOP_VNC_UNAVAILABLE','error'));
    socket.on('message', (data, binary) => {
      if (lease !== current || !binary || !Buffer.isBuffer(data) || upstream.writableLength + data.length > maxBuffer) {
        end(current,!binary||!Buffer.isBuffer(data)?'DESKTOP_INVALID_FRAME':'DESKTOP_UPSTREAM_BUFFER_LIMIT','warning'); return;
      }
      upstream.write(data);
    });
    upstream.on('data', (data) => {
      if (lease !== current || socket.bufferedAmount + data.length > maxBuffer) { end(current,'DESKTOP_CLIENT_BUFFER_LIMIT','warning'); return; }
      socket.send(data, { binary: true }, (error) => { if (error) end(current,'DESKTOP_SOCKET_SEND_ERROR','error'); });
    });
  });
}
