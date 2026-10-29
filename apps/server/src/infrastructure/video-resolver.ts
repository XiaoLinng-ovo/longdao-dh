import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { downloadPublicVideo } from './video-ingest.js';

const fallback='请补充可下载的视频直链，或上传已获授权的原视频文件。';
export function normalizeVideoPage(value:string) {
 const url=new URL(value);
 // Only the dedicated Douyin extractor may access a canonical video page.
 // Generic extractors and arbitrary URLs must never enter the subprocess.
 if(url.protocol!=='https:'||url.username||url.password||url.port||!['www.douyin.com','douyin.com'].includes(url.hostname)||!/^\/video\/\d{10,25}\/?$/.test(url.pathname)) {
  throw new Error('暂不支持自动解析此网页链接。'+fallback);
 }
 return 'https://www.douyin.com'+url.pathname.replace(/\/$/,'');
}
export function videoResolverBinary() {
 const bundled=fileURLToPath(new URL('../../../../.local/tools/'+(process.platform==='win32'?'yt-dlp.exe':'yt-dlp'),import.meta.url));
 return process.env.YT_DLP_PATH?.trim()||(existsSync(bundled)?bundled:'yt-dlp');
}
export function extractVideoUrl(info:unknown):string {
 if(!info||typeof info!=='object')throw new Error('视频解析结果无效。'+fallback);
 const result=info as {url?:unknown;vcodec?:string;acodec?:string;protocol?:string;_type?:string};
 if(result._type==='playlist'||typeof result.url!=='string'||result.vcodec==='none'||result.protocol?.includes('m3u8')||result.protocol?.includes('dash'))throw new Error('未获取到可直接下载的视频文件。'+fallback);
 const url=new URL(result.url);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('解析返回了不安全的视频地址。'+fallback);
 return url.href;
}
export async function resolveVideoPage(value:string):Promise<string> {
 const page=normalizeVideoPage(value);
 return new Promise((resolve,reject)=>{
  const child=spawn(videoResolverBinary(),[
   '--ignore-config','--no-plugin-dirs','--no-cache-dir','--no-update','--no-playlist',
   '--skip-download','--dump-single-json','--no-warnings','--socket-timeout','15',
   '--retries','0','--extractor-retries','0','--use-extractors','Douyin',
   '--format','best[ext=mp4][vcodec!=none][acodec!=none]/best[ext=mp4]/best','--',page,
  ],{windowsHide:true,env:{...process.env,HTTP_PROXY:'',HTTPS_PROXY:'',ALL_PROXY:'',http_proxy:'',https_proxy:'',all_proxy:''}});
  let output='',error='',settled=false;
  const finish=(reason?:Error,url?:string)=>{if(settled)return;settled=true;clearTimeout(timer);if(reason)reject(reason);else resolve(url!);};
  const timer=setTimeout(()=>{finish(new Error('网页解析超时。'+fallback));child.kill();},90000);
  child.stdout.on('data',(chunk:Buffer)=>{output+=chunk.toString();if(Buffer.byteLength(output)>2*1024*1024){finish(new Error('网页解析结果过大。'+fallback));child.kill();}});
  child.stderr.on('data',(chunk:Buffer)=>{error=(error+chunk.toString()).slice(-4000);});
  child.on('error',()=>finish(new Error('后台视频解析器不可用，请运行 npm run downloads:setup。'+fallback)));
  child.on('close',code=>{
   if(settled)return;
   if(code!==0){finish(new Error(/cookies|login|sign.?in|403|401/i.test(error)?'原视频需要登录或平台未允许匿名获取。'+fallback:'未能获取原视频，链接可能失效或受到平台限制。'+fallback));return;}
   try{finish(undefined,extractVideoUrl(JSON.parse(output)));}catch{finish(new Error('未获取到可下载的视频文件。'+fallback));}
  });
 });
}
export async function downloadResolvedVideo(value:string) {
 // Extracted URLs use the same DNS-pinned, size-limited downloader as direct files.
 return downloadPublicVideo(await resolveVideoPage(value));
}
