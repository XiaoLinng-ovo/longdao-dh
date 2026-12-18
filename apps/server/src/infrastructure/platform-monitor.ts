import { randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { isDatabaseConfigured, query } from './postgres.js';
import { redactFailureText } from './task-failure-record.js';
import { projectPath } from './project-root.js';

export const monitorCategories = ['api','business','browser','environment','file','alert'] as const;
export type MonitorCategory = typeof monitorCategories[number];
export type MonitorSeverity = 'info' | 'warning' | 'error';
export type MonitorEvent = {
  category: MonitorCategory; module: string; severity?: MonitorSeverity; code: string; stage: string;
  taskId?: string; videoId?: string; requestId?: string; sessionId?: string;
  // Message and suggestion must be application-authored, not upstream response text.
  message?: string; suggestion?: string; details?: Record<string, unknown>; dedupeKey?: string;
};

const numeric = new Set(['durationMs','statusCode','bytes','exitCode','sampleCount','samples','readyState','networkState','mediaCode','hasSource','players','matches','position','previewSeconds','fileSeconds','pageNumber','candidates','completed','files','limitSeconds','errno','screenWidth','screenHeight','outerWidth','outerHeight','innerWidth','innerHeight','screenX','screenY','devicePixelRatio','viewportWidth','viewportHeight','framebufferWidth','framebufferHeight','displayWidth','displayHeight','diskFreeBytes','diskTotalBytes','count','receivedBytes','totalBytes','previewDuration','timeoutMs']);
const identifiers = new Set(['productId','route','method','state','association','tool','browserVersion','pythonVersion','playwrightVersion','httpxVersion','nodeVersion','ffmpegVersion','ffprobeVersion','collectorSha','release','platform','component','status','errorCode','windowState']);
const booleans = new Set(['readable','writable','connected','directoryExists','configured','paused','headless','pluginDownloads']);
const token = (value: unknown, fallback = '') => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value) ? value : fallback;
const uuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
const taskId = (value: unknown) => uuid(value) ?? (typeof value === 'string' && /^\d{1,25}$/.test(value) ? value : undefined);

export function monitorDetails(input: Record<string, unknown> = {}) {
  const details: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (numeric.has(key) && typeof value === 'number' && Number.isFinite(value)) details[key] = value;
    else if (booleans.has(key) && typeof value === 'boolean') details[key] = value;
    else if (key === 'route' && typeof value === 'string' && /^\/[a-zA-Z0-9_/:.-]{1,200}$/.test(value)) details[key] = value;
    else if (key==='browserVersion'&&typeof value==='string'&&/^(?:(?:Chrome|Chromium)\/)?[\d.]{1,60}$/.test(value)) details[key]=value;
    else if (key==='release'&&typeof value==='string'&&/^[a-zA-Z0-9_./:-]{1,128}$/.test(value)&&!value.includes('://')) details[key]=value;
    else if (key !== 'route' && identifiers.has(key) && token(value)) details[key] = value;
  }
  return details;
}

export function monitorSuggestion(module: string, code: string, category: MonitorCategory) {
  if (code === 'COLLECTOR_DISK_LOW') return '检查采集输出目录所在磁盘的可用空间，核对暂存目录和归档保留策略。';
  if (code === 'VIDEO_CONSECUTIVE_FAILURES' || code === 'COLLECTION_CONSECUTIVE_FAILURES') return '按任务编号查看最近失败记录，确认是否集中在同一个阶段或错误码，再检查该阶段的依赖服务。';
  if (code === 'COLLECTION_INTERRUPTED_BY_RESTART' || code === 'BUYIN_COLLECTOR_ABNORMAL_EXIT') return '查看同一时段的容器退出状态、内存限制及采集器末尾日志，确认任务状态后再恢复。';
  if (/LOGIN_REQUIRED|CREDENTIALS_REQUIRED/.test(code)) return '在专用浏览器确认登录或远程显示服务的认证配置；不要在日志中粘贴凭据。';
  if (/TIMEOUT|timeout/i.test(code)) return '检查服务响应时间、网络连通性、任务超时配置及同一任务的前序日志。';
  if (/UNAVAILABLE|unreachable|unavailable/i.test(code)) return '检查对应服务进程、容器健康状态、端口及服务间网络。';
  if (/PERMISSION|FORBIDDEN|DENIED|permission/i.test(code)) return '检查当前账号、服务身份、工作目录及目标资源权限。';
  if (category === 'browser') return '检查专用浏览器、扩展、屏幕和窗口尺寸、登录状态及页面加载情况。';
  if (category === 'environment') return '检查部署版本、运行依赖、目录写权限、磁盘空间及服务连通性。';
  if (category === 'file') return '按任务和视频编号核对下载、归属验证、媒体处理、对象存储和数据库绑定日志。';
  if (category === 'api') return '按请求编号核对 API 状态码、服务日志及相应后台任务。';
  if (module.includes('video') || module.includes('buyin')) return '按任务和视频编号检查采集、文件及入库的前序日志。';
  return '按任务编号检查后台任务状态、依赖服务及前序错误记录。';
}

export function normalizeMonitorEvent(event: MonitorEvent) {
  const category = event.category;
  const module = token(event.module,'unknown');
  const code = token(event.code,'UNKNOWN_ERROR');
  const severity = event.severity ?? 'info';
  return { id: randomUUID(), occurred_at: new Date().toISOString(), category, module, severity, code, stage: token(event.stage,'unknown'),
    taskId: taskId(event.taskId), videoId: taskId(event.videoId), requestId: uuid(event.requestId) ??
      (typeof event.requestId==='string'&&/^req-\d{13}-[0-9a-f]{1,24}$/.test(event.requestId)?event.requestId:undefined), sessionId: uuid(event.sessionId),
    message: event.message ? redactFailureText(event.message).slice(0,500) : code,
    suggestion: event.suggestion ? redactFailureText(event.suggestion).slice(0,500) : (severity !== 'info' ? monitorSuggestion(module,code,category) : ''),
    details: monitorDetails(event.details), dedupeKey: event.dedupeKey };
}

// Bounded queue: avoid unbounded database work during an outage.
type StoredEvent = ReturnType<typeof normalizeMonitorEvent>;
const pending: StoredEvent[] = [];
let draining: Promise<void> | undefined;
let dropped = 0;
let replaying: Promise<void> | undefined;
const spoolDirectory=()=>resolve(process.env.PLATFORM_MONITOR_SPOOL_DIR||projectPath('.local','platform-monitor-spool'));
const spoolPattern=/^monitor-\d{13}-[0-9a-f-]{36}\.json$/;

async function persist(batch: StoredEvent[]) {
  if(!isDatabaseConfigured())throw new Error('DATABASE_NOT_CONFIGURED');
  await query(`INSERT INTO platform_monitor_events(id,occurred_at,category,module,severity,code,stage,task_id,video_id,request_id,session_id,message,suggestion,details,dedupe_key)
    SELECT id,occurred_at,category,module,severity,code,stage,task_id,video_id,request_id,session_id,message,suggestion,details,dedupe_key
    FROM jsonb_to_recordset($1::jsonb) AS t(id uuid,occurred_at timestamptz,category text,module text,severity text,code text,stage text,task_id text,video_id text,request_id text,session_id text,message text,suggestion text,details jsonb,dedupe_key text)
    ON CONFLICT DO NOTHING`, [JSON.stringify(batch.map(e=>({...e,task_id:e.taskId,video_id:e.videoId,request_id:e.requestId,session_id:e.sessionId,dedupe_key:e.dedupeKey}))) ]);
}

// Only normalized events reach this private, bounded spool. A replay is idempotent by event ID.
async function spool(batch: StoredEvent[]) {
  const directory=spoolDirectory();
  await mkdir(directory,{recursive:true,mode:0o700});
  const names=(await readdir(directory)).filter(name=>spoolPattern.test(name)).sort();
  const files=await Promise.all(names.map(async name=> {try{return {name,size:(await stat(join(directory,name))).size};}catch{return {name,size:0};}}));
  const data=JSON.stringify(batch);
  let size=files.reduce((total,file)=>total+file.size,0)+Buffer.byteLength(data);
  for(const file of files) {
    if(size<=20*1024*1024&&Number(file.name.slice(8,21))>Date.now()-7*86400000)continue;
    await unlink(join(directory,file.name)).catch(()=>{});size-=file.size;
  }
  const file=join(directory,`monitor-${Date.now()}-${randomUUID()}.json`);
  await writeFile(file+'.tmp',data,{flag:'wx',mode:0o600,flush:true});
  await rename(file+'.tmp',file);
}

export async function replayMonitorSpool() {
  if(replaying)return replaying;
  replaying=(async()=>{
    const directory=spoolDirectory();
    const names=await readdir(directory).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return [];throw error;});
    for(const name of names.filter(name=>spoolPattern.test(name)).sort().slice(0,20)){
      const path=join(directory,name);
      const data=JSON.parse(await readFile(path,'utf8')) as StoredEvent[];
      await persist(data);
      await unlink(path);
    }
  })().catch(()=>{console.error('[platform-monitor] pending disk records retained; replay will be retried');}).finally(()=>{replaying=undefined;});
  return replaying;
}
async function drain() {
  while (pending.length) {
    const batch = pending.splice(0,100);
    try {
      await persist(batch);
    } catch {
      if(isDatabaseConfigured())try{await spool(batch);continue;}catch{/* Log to the service's own output if disk persistence is also unavailable. */}
      for (const event of batch) console.error('[platform-monitor:fallback]', JSON.stringify(event));
    }
  }
  if (dropped) { console.error('[platform-monitor] queue capacity exceeded; dropped events:', dropped); dropped=0; }
}
export function recordMonitor(event: MonitorEvent) {
  if (pending.length >= 2000) {
    if (event.severity && event.severity !== 'info') console.error('[platform-monitor:fallback]', JSON.stringify(normalizeMonitorEvent(event)));
    else dropped++;
    return;
  }
  pending.push(normalizeMonitorEvent(event));
  if (!draining) draining = Promise.resolve().then(drain).finally(()=>{draining=undefined;if(pending.length) void flushMonitor();});
}
export async function flushMonitor() {
  while (draining || pending.length) {
    if (!draining) draining = drain().finally(()=>{draining=undefined;});
    await draining;
  }
}

const errors = new WeakMap<FastifyRequest,string>();
export function markMonitorError(request: FastifyRequest, code: string) { errors.set(request,token(code,'REQUEST_FAILED')); }
export function registerPlatformMonitorHttp(app: FastifyInstance) {
  app.addHook('onError', async (request,_reply,error)=>{ if(!errors.has(request))markMonitorError(request,error.validation ? 'INVALID_REQUEST' : error.code ?? 'INTERNAL_ERROR'); });
  app.addHook('onResponse', async (request,reply)=>{
    const route = request.routeOptions.url ?? (request.url.startsWith('/api/')?'/api/unmatched':undefined);
    if (!route?.startsWith('/api/') || request.method === 'OPTIONS') return;
    const status = reply.statusCode;
    const errorCode = errors.get(request);
    if (status < 400 && !errorCode && (route === '/api/health' || route.startsWith('/api/v1/platform/error-monitor'))) return;
    const parts = route.split('/');
    const module = parts[2] === 'v1' ? parts[3] : parts[2];
    const params = (request.params ?? {}) as Record<string,unknown>;
    recordMonitor({ category:'api', module:module ?? 'api', severity:status >= 500 ? 'error' : status >= 400 || errorCode ? 'warning' : 'info',
      code:errorCode ?? (status >= 400 ? `HTTP_${status}` : 'HTTP_OK'), stage:'response',
      requestId:request.requestId, taskId:taskId(params.taskId ?? params.runId ?? params.jobId ?? params.id),
      details:{route,method:request.method,statusCode:status,durationMs:Math.round(reply.elapsedTime)} });
  });
}
