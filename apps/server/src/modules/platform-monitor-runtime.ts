import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, statfs, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { isDatabaseConfigured, query } from '../infrastructure/postgres.js';
import { recordMonitor, flushMonitor, replayMonitorSpool } from '../infrastructure/platform-monitor.js';
import { buyinCollectorRoot } from '../infrastructure/project-root.js';
import { getRedisClient, isRedisConfigured } from '../infrastructure/redis.js';
import { getObjectStorage } from '../infrastructure/storage.js';
import { buyinPluginDownloadsEnabled, pluginBrowserEndpoint } from './buyin-plugin-browser.js';

const exec=promisify(execFile);
const command=async(file:string,args:string[])=>(await exec(file,args,{timeout:5000,maxBuffer:8192,windowsHide:true})).stdout.trim();

export function startPlatformMonitoring() {
  if (!isDatabaseConfigured()) return async()=>{};
  const unhealthy=new Set<string>();
  const outstanding=new Map<string,Promise<Record<string,unknown>>>();
  async function check(module:string,component:string,probe:()=>Promise<Record<string,unknown>>) {
    const previously=outstanding.get(component);
    const work=previously??Promise.resolve().then(probe);
    if(!previously){outstanding.set(component,work);void work.finally(()=>outstanding.delete(component)).catch(()=>{});}
    const started=Date.now();
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      const details=await Promise.race([work,new Promise<Record<string,unknown>>((_,reject)=>{timer=setTimeout(()=>reject(new Error('TIMEOUT')),6000);})]);
      recordMonitor({category:'environment',module,stage:component,code:'ENVIRONMENT_CHECK_OK',details:{...details,component,durationMs:Date.now()-started}});
      if(unhealthy.delete(component))recordMonitor({category:'alert',module,stage:component,code:'SERVICE_RECOVERED'});
    } catch {
      recordMonitor({category:'environment',module,stage:component,code:'ENVIRONMENT_CHECK_FAILED',severity:'error',details:{component,durationMs:Date.now()-started}});
      if(!unhealthy.has(component)){
        unhealthy.add(component);
        recordMonitor({category:'alert',module,stage:component,code:'SERVICE_UNAVAILABLE',severity:'error',details:{component}});
      }
    } finally { if(timer)clearTimeout(timer); }
  }
  async function sweep(first:boolean) {
    const checks=[check('api','postgres',async()=>{await query('SELECT 1');return {connected:true};})];
    if(isRedisConfigured())checks.push(check('api','redis',async()=>{if(await getRedisClient().ping()!=='PONG')throw new Error();return {connected:true};}));
    if(getObjectStorage().isConfigured())checks.push(check('storage','storage-bucket',async()=>{await getObjectStorage().probeBucket();return {connected:true};}));
    if(process.env.BUYIN_COLLECTOR_ENABLED?.trim().toLowerCase()==='true') {
      const root=resolve(process.env.BUYIN_COLLECTOR_RUNS_DIR?.trim()||'incoming/buyin-collector');
      checks.push(check('buyin-collector','collector-output',async()=>{await access(root,constants.R_OK|constants.W_OK);return {readable:true,writable:true,directoryExists:true};}));
      checks.push(check('buyin-collector','disk',async()=>{
        const disk=await statfs(root);
        const diskFreeBytes=disk.bavail*disk.bsize, diskTotalBytes=disk.blocks*disk.bsize;
        if (diskFreeBytes<1024**3)recordMonitor({category:'alert',module:'buyin-collector',stage:'disk',code:'COLLECTOR_DISK_LOW',severity:'warning',details:{diskFreeBytes,diskTotalBytes},dedupeKey:`collector-disk:${Math.floor(Date.now()/3_600_000)}`});
        return {diskFreeBytes,diskTotalBytes};
      }));
      if(buyinPluginDownloadsEnabled())checks.push(check('buyin-collector','browser-cdp',async()=>{
        const response=await fetch(new URL('/json/version',pluginBrowserEndpoint()),{signal:AbortSignal.timeout(4500),redirect:'error'});
        if(!response.ok){await response.body?.cancel();throw new Error();}
        const data=await response.json() as {Browser?:string};
        return {connected:true,browserVersion:data.Browser?.match(/^(?:Chrome|Chromium)\/([\d.]+)$/)?.[1]};
      }));
      if(first||unhealthy.has('collector-script'))checks.push(check('buyin-collector','collector-script',async()=>({
        readable:true,collectorSha:createHash('sha256').update(await readFile(`${await buyinCollectorRoot()}/buyin_hot_video.py`)).digest('hex'),
      })));
      if(first||unhealthy.has('collector-python'))checks.push(check('buyin-collector','collector-python',async()=>{
        const result=await command(process.env.BUYIN_COLLECTOR_PYTHON?.trim()||(process.platform==='win32'?'py':'python3'),['-c','import platform, importlib.metadata as m; print(platform.python_version()); print(m.version("playwright")); print(m.version("httpx"))']);
        const [pythonVersion,playwrightVersion,httpxVersion]=result.split(/\r?\n/);
        return {pythonVersion,playwrightVersion,httpxVersion};
      }));
      for(const tool of ['ffmpeg','ffprobe'] as const)if(first||unhealthy.has(tool))checks.push(check('buyin-collector',tool,async()=>{
        const result=await command(process.env[`${tool.toUpperCase()}_PATH`]?.trim()||tool,['-version']);
        const version=result.match(/^[a-z]+ version ([\w.-]+)/)?.[1];
        if(!version)throw new Error();
        return {[`${tool}Version`]:version};
      }));
    }
    await Promise.all(checks);
    if(unhealthy.has('postgres'))return;
    await replayMonitorSpool();
    // Only the latest three different collection runs for a workspace can form a streak.
    const failures=await query<{taskId:string}>(`WITH latest AS (
      SELECT DISTINCT ON(e.task_id) e.task_id,e.code,e.occurred_at,r.workspace_id
      FROM platform_monitor_events e JOIN buyin_collection_runs r ON r.id::text=e.task_id
      WHERE e.module='buyin-collector' AND e.stage='run' AND e.code<>'COLLECTION_STARTED' AND e.occurred_at>now()-interval '1 day'
      ORDER BY e.task_id,e.occurred_at DESC,e.id DESC
    ), ranked AS (
      SELECT *, row_number() OVER(PARTITION BY workspace_id ORDER BY occurred_at DESC,task_id) AS rank FROM latest
    ) SELECT (array_agg(task_id ORDER BY rank))[1] AS "taskId" FROM ranked WHERE rank<=3
      GROUP BY workspace_id HAVING count(*)=3 AND bool_and(code NOT IN ('COLLECTION_SUCCEEDED','COLLECTION_PARTIAL'))`);
    for(const row of failures?.rows??[])recordMonitor({category:'alert',module:'buyin-collector',stage:'collection',code:'COLLECTION_CONSECUTIVE_FAILURES',severity:'error',taskId:row.taskId,details:{count:3},dedupeKey:`collection-streak:${row.taskId}`});
    const videoFailures=await query<{taskId:string;videoId:string}>(`WITH latest AS (
      SELECT DISTINCT ON(task_id,video_id) task_id,video_id,severity,occurred_at,id
      FROM platform_monitor_events WHERE task_id IS NOT NULL AND video_id IS NOT NULL AND module='buyin-collector'
      AND (stage='video-failure' OR code IN ('VIDEO_BIND_CONFIRMED','VIDEO_UPLOAD_AND_BIND_CONFIRMED')) AND occurred_at>now()-interval '1 day'
      ORDER BY task_id,video_id,occurred_at DESC,id DESC
    ), ranked AS (SELECT *,row_number() OVER(PARTITION BY task_id ORDER BY occurred_at DESC,id DESC) AS rank FROM latest)
    SELECT task_id AS "taskId",(array_agg(video_id ORDER BY rank))[1] AS "videoId" FROM ranked WHERE rank<=3
    GROUP BY task_id HAVING count(*)=3 AND bool_and(severity='error')`);
    for(const row of videoFailures?.rows??[])recordMonitor({category:'alert',module:'buyin-collector',stage:'video-failure-streak',code:'VIDEO_CONSECUTIVE_FAILURES',severity:'error',taskId:row.taskId,videoId:row.videoId,details:{count:3},dedupeKey:`video-streak:${row.taskId}:${row.videoId}`});
    if(first||new Date().getUTCMinutes()<5) {
      await query(`DELETE FROM platform_monitor_events WHERE id IN (SELECT id FROM platform_monitor_events
        WHERE occurred_at < now() - CASE WHEN severity='info' THEN interval '7 days' ELSE interval '30 days' END
        ORDER BY occurred_at LIMIT 20000)`);
    }
  }
  recordMonitor({category:'environment',module:'api',stage:'startup',code:'API_STARTED',details:{nodeVersion:process.version,platform:process.platform,release:process.env.APP_RELEASE??process.env.PUBLIC_TEST_RELEASE}});
  let active:Promise<void>|undefined;
  const run=(first=false)=>{
    if(!active)active=sweep(first).catch(()=>{console.error('[platform-monitor] periodic check failed');}).finally(()=>{active=undefined;});
  };
  run(true);
  const timer=setInterval(run,60_000).unref();
  return async()=>{clearInterval(timer);await active;await flushMonitor();};
}
