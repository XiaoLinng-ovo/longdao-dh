/** Local-only RPA executor. It uses the permitted download UI in a logged-in Edge. */
import { chromium, type BrowserContext, type Download, type Page } from 'playwright';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { loadRootEnv } from '../apps/server/src/infrastructure/load-env.js';
import { query, closeDatabase } from '../apps/server/src/infrastructure/postgres.js';
import { claimDownloadJob, failDownloadJob, ingestDownloadBuffer } from '../apps/server/src/modules/video-download-service.js';
import { MAX_VIDEO_BYTES, verifyIngestEnvironment } from '../apps/server/src/infrastructure/video-ingest.js';

loadRootEnv();
const option=(name:string)=>{const index=process.argv.indexOf(name);return index>=0?process.argv[index+1]:undefined;};
const workspaceId=option('--workspace')??process.env.DOWNLOAD_WORKSPACE_ID;
if(!workspaceId||!/^[0-9a-f-]{36}$/i.test(workspaceId))throw new Error('请提供 --workspace 工作空间UUID，或设置 DOWNLOAD_WORKSPACE_ID');
const cdp=process.env.DOWNLOAD_BROWSER_CDP_URL??'http://127.0.0.1:9223';
const endpoint=new URL(cdp);
if(!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname))throw new Error('RPA 只允许连接本机浏览器');
const outputRoot=resolve('incoming/video-downloads');
await mkdir(outputRoot,{recursive:true});
await verifyIngestEnvironment();
if (!getObjectStorage().isConfigured()) throw new Error('素材存储未配置，请检查项目 .env');
if (!(await query('SELECT 1 FROM workspaces WHERE id=$1',[workspaceId]))?.rowCount) throw new Error('工作空间不存在');
if (process.argv.includes('--check')) {
 await getObjectStorage().ensureBucket();
 console.log('下载执行器环境检查通过：数据库、工作空间、素材存储、FFmpeg/FFprobe。浏览器连接及登录需在启动后确认。');
 await closeDatabase(); process.exit(0);
}
let stopped=false;
process.on('SIGINT',()=>{stopped=true;});process.on('SIGTERM',()=>{stopped=true;});
const heartbeat=async(state:string,detail:string)=>{
 await query('INSERT INTO video_download_agents(workspace_id,state,detail) VALUES($1,$2,$3) ON CONFLICT(workspace_id) DO UPDATE SET state=EXCLUDED.state,detail=EXCLUDED.detail,heartbeat_at=now()',[workspaceId,state,detail]);
};
let lastState='connecting';let lastDetail='正在连接本机已登录浏览器';
const report=async(state:string,detail:string)=>{lastState=state;lastDetail=detail;console.log(`[${state}] ${detail}`);await heartbeat(state,detail);};
const timer=setInterval(()=>void heartbeat(lastState,lastDetail).catch(()=>undefined),10000);

async function clickDownload(page:Page):Promise<Download>{
 const names=/^(下载|下载视频|保存视频|保存到本地|下载到本地|Download|Save video)$/i;
 const tryVisible=async()=>{
  for(const role of ['button','link','menuitem'] as const){
   const candidates=page.getByRole(role,{name:names});
   for(let i=0;i<await candidates.count();i++){
    const candidate=candidates.nth(i);
    if(await candidate.isVisible()&&await candidate.isEnabled()){
     const waiting=page.waitForEvent('download',{timeout:45000});
     waiting.catch(()=>undefined);
     await candidate.click({timeout:10000});
     return await waiting;
    }
   }
  }
 };
 let download=await tryVisible();if(download)return download;
 // Only visible page controls are used; no hidden player URL extraction.
 for(const name of ['更多','分享']){
  const menu=page.getByRole('button',{name,exact:true});
  if(await menu.count()===1&&await menu.isVisible()){
   await menu.click();download=await tryVisible();if(download)return download;
  }
 }
 throw new Error('页面没有可用的下载入口。请确认已登录且该视频允许下载，或在平台中补传文件。');
}

async function runBrowserQueue(context:BrowserContext){
 await report('ready','本机浏览器已连接，等待下载任务；若网页要求登录，请在专用 Edge 中登录。');
 while(!stopped){
  const job=await claimDownloadJob('browser',workspaceId);
  if(!job){await new Promise(r=>setTimeout(r,2000));continue;}
  let page:Page|undefined;
  try{
   const url=new URL(job.sourceUrl);
   if(!/(^|\.)(douyin\.com|jinritemai\.com)$/.test(url.hostname))throw new Error('该网页暂不支持自动 RPA 下载，请在平台补传文件');
   page=await context.newPage();
   await report('working','正在通过网页下载：'+job.title);
   await page.goto(job.sourceUrl,{waitUntil:'domcontentloaded',timeout:45000});
   const video=page.locator('video').first();
   await video.waitFor({state:'visible',timeout:10000}).catch(()=>undefined);
   const download=await clickDownload(page);
   const folder=join(outputRoot,job.id);await mkdir(folder,{recursive:true});
   const target=join(folder,'original.mp4');
   await download.saveAs(target);
   const failure=await download.failure();if(failure)throw new Error('浏览器下载失败：'+failure);
   const size=(await stat(target)).size;
   if(!size||size>MAX_VIDEO_BYTES)throw new Error('下载文件为空或超过 250MB');
   await report('working','原视频已保存，正在上传并校验：'+job.title);
   await ingestDownloadBuffer(job,await readFile(target));
   await report('ready','原视频已上传到素材库，继续处理后续素材');
  }catch(error){
   const message=error instanceof Error?error.message:'RPA 下载失败';
   await failDownloadJob(job.id,job.leaseToken!,message);
   await report('needs_action',message);
  }finally{await page?.close().catch(()=>undefined);}
 }
}
try{
 let launchedContext:BrowserContext|undefined;
 if(process.argv.includes('--launch')){
  const profile=resolve('.local/video-download-edge-profile');
  // Dedicated persistent profile: never copy or modify the user's primary Edge profile.
  launchedContext=await chromium.launchPersistentContext(profile,{channel:'msedge',headless:false,acceptDownloads:true,args:['--remote-debugging-port='+endpoint.port]});
  const tab=launchedContext.pages()[0]??await launchedContext.newPage();
  await tab.goto('https://www.douyin.com/',{waitUntil:'domcontentloaded'});
  await report('login_required','请在专用 Edge 中完成抖音登录，再回终端按 Enter 开始处理任务。');
  const input=createInterface({input:process.stdin,output:process.stdout});
  try { await input.question('请先在打开的 Edge 中登录抖音，完成后按 Enter 开始下载：'); } finally { input.close(); }
 }
 while(!stopped){
  let browser;
  try{
   browser=await chromium.connectOverCDP(cdp,{timeout:5000});
   const context=browser.contexts()[0];if(!context)throw new Error('浏览器上下文不可用');
   await runBrowserQueue(context);
  }catch{
   if(!stopped)await report('disconnected','无法连接本机 Edge。运行 npm run downloads:browser -- --workspace 工作空间UUID，并在专用浏览器中登录抖音。');
   await new Promise(r=>setTimeout(r,5000));
  }finally{await browser?.close().catch(()=>undefined);}
 }
 await launchedContext?.close();
}finally{
 clearInterval(timer);await report('offline','本机 RPA 执行器已停止').catch(()=>undefined);await closeDatabase();
}
