/** Local-only RPA executor. It uses the permitted download UI in a logged-in Edge. */
import { chromium, type BrowserContext, type Download, type Page } from 'playwright';
import { mkdir, readFile, rm, stat, statfs } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.js';
import { loadRootEnv } from '../apps/server/src/infrastructure/load-env.js';
import { query, closeDatabase } from '../apps/server/src/infrastructure/postgres.js';
import { claimDownloadJob, failDownloadJob, ingestDownloadBuffer } from '../apps/server/src/modules/video-download-service.js';
import { MAX_VIDEO_BYTES, verifyIngestEnvironment } from '../apps/server/src/infrastructure/video-ingest.js';
import { openBrowserJob, requeueOnBrowserDisconnect } from './video-download-agent-state.mjs';
import { mediaFromDetail, videoIdFromUrl } from './douyin-player-media.mjs';

await loadRootEnv();
const option=(name:string)=>{const index=process.argv.indexOf(name);return index>=0?process.argv[index+1]:undefined;};
const workspaceId=option('--workspace')??process.env.DOWNLOAD_WORKSPACE_ID;
if(!workspaceId||!/^[0-9a-f-]{36}$/i.test(workspaceId))throw new Error('请提供 --workspace 工作空间UUID，或设置 DOWNLOAD_WORKSPACE_ID');
const cdp=process.env.DOWNLOAD_BROWSER_CDP_URL??'http://127.0.0.1:9223';
const endpoint=new URL(cdp);
if(!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname))throw new Error('RPA 只允许连接本机浏览器');
const browserProfile=resolve(process.env.DOWNLOAD_BROWSER_PROFILE??'.local/video-direct-login-profile');
const betweenDownloadsMs=Math.min(120_000,Math.max(2_000,Number(process.env.DOWNLOAD_BROWSER_DELAY_MS??'8000')||8000));
const requestedLimitText=option('--limit')??process.env.DOWNLOAD_BATCH_LIMIT?.trim();
const batchLimit=requestedLimitText?Number(requestedLimitText):undefined;
if(batchLimit!==undefined&&(!Number.isInteger(batchLimit)||batchLimit<1||batchLimit>50))throw new Error('--limit 必须是 1 到 50 之间的整数');
const outputRoot=resolve('incoming/video-downloads');
const waitForLogin=process.argv.includes('--wait-for-login');
const drain=process.argv.includes('--drain');
await mkdir(outputRoot,{recursive:true});
await verifyIngestEnvironment();
if (!getObjectStorage().isConfigured()) throw new Error('素材存储未配置，请检查 PostgreSQL 配置');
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
 const videoBox=await page.locator('video').first().boundingBox();
 if(!videoBox)throw new Error('页面未加载出可播放的视频，无法获取原视频。');
 // Never follow site-wide app-install links (for example "下载抖音精选").
 const nearPlayer=async(candidate:ReturnType<Page['locator']>)=>{
  const box=await candidate.boundingBox();
  return !!box&&box.x+box.width>videoBox.x&&box.x<videoBox.x+videoBox.width&&box.y+box.height>videoBox.y&&box.y<videoBox.y+videoBox.height+120;
 };
 const tryVisible=async()=>{
  for(const role of ['button','link','menuitem'] as const){
   const candidates=page.getByRole(role,{name:names});
   for(let i=0;i<await candidates.count();i++){
    const candidate=candidates.nth(i);
    if(await candidate.isVisible()&&await candidate.isEnabled()&&await nearPlayer(candidate)){
     const waiting=page.waitForEvent('download',{timeout:45000});
     waiting.catch(()=>undefined);
     await candidate.click({timeout:10000});
     return await waiting;
    }
   }
  }
 };
 let download=await tryVisible();if(download)return download;
 // Only visible official download controls are clicked. The player media URL is
 // used later as a read-only fallback when those controls are unavailable.
 for(const name of ['更多','分享']){
  const menu=page.getByRole('button',{name,exact:true});
  if(await menu.count()===1&&await menu.isVisible()&&await nearPlayer(menu)){
   await menu.click();download=await tryVisible();if(download)return download;
  }
 }
 throw new Error('该视频在抖音网页未开放官方下载入口，请在平台中上传本地视频。');
}

async function downloadPlayerMedia(page:Page,sourceUrl:string):Promise<Buffer>{
 const player=page.locator('video').first();
 if(!await player.count())throw new Error('页面中没有可用的视频播放器');
 const expectedId=videoIdFromUrl(sourceUrl)??videoIdFromUrl(page.url());
 if(!expectedId||videoIdFromUrl(page.url())!==expectedId)throw new Error('视频页面编号与原始链接不一致，已停止以免上传推荐视频');
 const ssr=await page.evaluate(()=>((window as any).SSR_RENDER_DATA?.app?.videoDetail??null));
 let mediaUrl=mediaFromDetail(ssr,expectedId);
 if(!mediaUrl){
  const detail=await page.evaluate(async(id)=>{
   const controller=new AbortController();
   const timer=setTimeout(()=>controller.abort(),10000);
   try {
    const response=await fetch('/aweme/v1/web/aweme/detail/?aweme_id='+id+'&aid=6383&channel=channel_pc_web&device_platform=webapp',{credentials:'include',signal:controller.signal});
    const data=await response.json();
    return data.status_code===0?data.aweme_detail:null;
   } catch { return null; } finally { clearTimeout(timer); }
  },expectedId);
  mediaUrl=mediaFromDetail(detail,expectedId);
 }
 if(!mediaUrl)throw new Error('已登录页面未返回编号匹配的完整视频地址（播放器为分段流）');

 const response=await page.context().request.get(mediaUrl,{
  headers:{Referer:page.url(),Range:'bytes=0-'},
  timeout:120000,
  failOnStatusCode:false
 });
 try {
 if(![200,206].includes(response.status()))throw new Error(`媒体流请求失败，HTTP ${response.status()}`);
 const headers=response.headers();
 const mediaType=(headers['content-type']??'').toLowerCase();
 if(mediaType&&!/^(?:video\/|application\/(?:mp4|octet-stream)|binary\/octet-stream)/i.test(mediaType))throw new Error('播放器返回的内容不是可识别的视频文件');
 const rangeTotal=Number(/\/(\d+)\s*$/.exec(headers['content-range']??'')?.[1]);
 const declaredSize=Number.isFinite(rangeTotal)&&rangeTotal>0?rangeTotal:Number(headers['content-length']??0);
 if(declaredSize>MAX_VIDEO_BYTES)throw new Error('播放器原视频超过 250MB');
 const buffer=await response.body();
 if(!buffer.length)throw new Error('播放器媒体流下载结果为空');
 if(buffer.length>MAX_VIDEO_BYTES)throw new Error('播放器原视频超过 250MB');
 if(declaredSize>0&&buffer.length!==declaredSize)throw new Error('播放器媒体流不完整，已拒绝上传截断视频');
 return buffer;
 } finally { await response.dispose(); }
}

async function runBrowserQueue(context:BrowserContext):Promise<'drained'|'limit'|'stopped'>{
 await report('ready','本机浏览器已连接，等待下载任务；若网页要求登录，请在专用 Edge 中登录。');
 let processed=0,succeeded=0;
 while(!stopped&&(batchLimit===undefined||processed<batchLimit)){
  for(const path of [outputRoot,resolve('.local/minio/data')]){
   const disk=await statfs(path);
   if(disk.bavail*disk.bsize<3*1024**3){
    stopped=true;
    await report('needs_action','素材存储盘可用空间不足 3GB，已暂停下载，未删除任何现有视频。');
    return 'stopped';
   }
  }
  const next=await openBrowserJob(context,()=>claimDownloadJob('browser',workspaceId));
  if(!next){
   if(drain){
    await report('ready',processed?`待下载任务已处理完，本次成功上传 ${succeeded}/${processed} 条。`:'当前没有待下载的视频任务。');
    return 'drained';
   }
   await new Promise(r=>setTimeout(r,2000));continue;
  }
  const {job,page}=next;
  processed++;
  let folder:string|undefined;
  try{
   const url=new URL(job.sourceUrl);
   if(!/(^|\.)(douyin\.com|jinritemai\.com)$/.test(url.hostname))throw new Error('该网页暂不支持自动 RPA 下载，请在平台补传文件');
   await report('working',`正在通过网页下载${batchLimit?` ${processed}/${batchLimit}`:`第 ${processed} 条`}：`+job.title);
   await page.goto(job.sourceUrl,{waitUntil:'domcontentloaded',timeout:45000});
   const pageText=(await page.locator('body').innerText({timeout:10000}).catch(()=>''));
   const currentUrl=page.url();
   if(/passport\.douyin\.com|\/(?:login|signin)(?:[/?#]|$)/i.test(currentUrl)||/请先登录|扫码登录|登录后免费畅享/.test(pageText))throw new Error('浏览器登录态已失效，请在打开的专用 Edge 中重新登录抖音后再继续。');
   if(/请完成.{0,8}验证|拖动滑块|验证后继续访问|访问过于频繁/.test(pageText))throw new Error('抖音要求访问验证，已停止本批次以避免继续触发风控。');
   const video=page.locator('video').first();
   await video.waitFor({state:'visible',timeout:10000}).catch(()=>undefined);
   let buffer:Buffer;
   try{
    const download=await clickDownload(page);
    folder=join(outputRoot,job.id);await mkdir(folder,{recursive:true});
    const target=join(folder,'original.mp4');
    const suggestedFilename=download.suggestedFilename();
    if(/\.(?:exe|msi|apk|dmg)$/i.test(suggestedFilename))throw new Error('页面下载入口返回的是安装程序而不是原视频');
    console.log(`[download] ${job.id} -> ${suggestedFilename}`);
    await download.saveAs(target);
    const failure=await download.failure();if(failure)throw new Error('浏览器下载失败：'+failure);
    const size=(await stat(target)).size;
    if(!size||size>MAX_VIDEO_BYTES)throw new Error('下载文件为空或超过 250MB');
    buffer=await readFile(target);
   }catch(officialError){
    const officialMessage=officialError instanceof Error?officialError.message:'官方下载入口不可用';
    await report('working','官方下载入口不可用，正在从已登录播放器读取原视频：'+job.title);
    try{
     buffer=await downloadPlayerMedia(page,job.sourceUrl);
     console.log(`[download] ${job.id} -> player media stream`);
    }catch(mediaError){
     const mediaMessage=mediaError instanceof Error?mediaError.message:'播放器媒体流下载失败';
     throw new Error(`官方下载入口不可用，播放器媒体流也无法下载：${mediaMessage}（官方入口：${officialMessage}）`);
    }
   }
   await report('working','原视频已保存，正在上传并校验：'+job.title);
   await ingestDownloadBuffer(job,buffer);
   succeeded++;
   await report('ready',`原视频已上传到素材库，本批成功 ${succeeded}/${processed}，继续处理后续素材`);
  }catch(error){
   const message=error instanceof Error?error.message:'RPA 下载失败';
   if(await requeueOnBrowserDisconnect(error,context.browser()?.isConnected()??false,()=>query(
    "UPDATE video_download_jobs SET status='awaiting_rpa',lease_token=NULL,lease_until=NULL,error_message=NULL,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND lease_token=$3 AND status IN ('downloading','uploading','verifying')",
    [job.id,workspaceId,job.leaseToken],
   )))throw error;
   await failDownloadJob(job.id,job.leaseToken!,message);
   if(/登录态已失效|请先登录|扫码登录/.test(message)){
    await report('login_required',message);
    if(process.argv.includes('--launch')){
     await waitForLoginConfirmation();
     continue;
    }
    stopped=true;
   }else{
    await report('needs_action',message);
    if(/要求访问验证|拖动滑块|访问过于频繁/.test(message))stopped=true;
   }
  }finally{
   await page?.close().catch(()=>undefined);
   if(folder&&resolve(folder).startsWith(outputRoot+sep))await rm(folder,{recursive:true,force:true}).catch(()=>undefined);
  }
  if(!stopped)await new Promise(resolve=>setTimeout(resolve,betweenDownloadsMs));
 }
 if(batchLimit!==undefined&&processed>=batchLimit){
  await report('ready',`本次限定批次已处理 ${processed}/${batchLimit} 条，成功上传 ${succeeded} 条。`);
  return 'limit';
 }
 return 'stopped';
}
async function waitForLoginConfirmation(){
 await report('login_required','请在专用 Edge 中完成抖音登录，回到平台后点击“我已登录，继续下载”。');
 while(!stopped){
  const agent=await query<{state:string}>('SELECT state FROM video_download_agents WHERE workspace_id=$1',[workspaceId]);
  if(agent?.rows[0]?.state==='login_confirmed')return;
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
}
try{
 let launchedContext:BrowserContext|undefined;
 const launchBrowser=async()=>{
  // Use only the dedicated profile where the user previously logged in; it is
  // separate from the normal Edge profile and is never copied or inspected.
  launchedContext=await chromium.launchPersistentContext(browserProfile,{channel:'msedge',headless:false,acceptDownloads:true,args:['--remote-debugging-port='+endpoint.port]});
  const tab=launchedContext.pages()[0]??await launchedContext.newPage();
  await tab.goto('https://www.douyin.com/',{waitUntil:'domcontentloaded'});
  await report(waitForLogin?'login_required':'ready',waitForLogin?'专用 Edge 已启动，请先在该窗口登录抖音。':'专用 Edge 已启动，将使用其中已保存的抖音登录态处理下载任务。');
 };
 let loginWaited=false;
 let queueFinished=false;
 while(!stopped&&!queueFinished){
  let browser;
  try{
   if(process.argv.includes('--launch')&&!launchedContext)await launchBrowser();
   if(waitForLogin&&!loginWaited){await waitForLoginConfirmation();loginWaited=true;}
   let context=launchedContext;
   if(!context){browser=await chromium.connectOverCDP(cdp,{timeout:5000});context=browser.contexts()[0];}
   if(!context)throw new Error('浏览器上下文不可用');
   const outcome=await runBrowserQueue(context);
   if(outcome==='drained'||outcome==='limit')queueFinished=true;
  }catch(error){
   console.error('[browser-disconnected]',error instanceof Error?error.message:String(error));
   await launchedContext?.close().catch(()=>undefined);launchedContext=undefined;
   if(!stopped)await report('disconnected','无法连接本机 Edge。运行 npm run downloads:browser -- --workspace 工作空间UUID，并在专用浏览器中登录抖音。');
   await new Promise(r=>setTimeout(r,5000));
  }finally{await browser?.close().catch(()=>undefined);}
 }
 await launchedContext?.close();
}finally{
 clearInterval(timer);if(!['needs_action','login_required'].includes(lastState))await report('offline','本机 RPA 执行器已停止').catch(()=>undefined);await closeDatabase();
}
