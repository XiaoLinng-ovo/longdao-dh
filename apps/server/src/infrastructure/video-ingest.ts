import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createVideoEnvironmentVerifier, VideoToolError } from './video-validator-environment.js';

export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
export const MAX_POSTER_BYTES = 8 * 1024 * 1024;
const deniedV4 = new BlockList();
const deniedV6 = new BlockList();
for (const [ip, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]] as const) deniedV4.addSubnet(ip,bits,'ipv4');
for (const [ip,bits] of [['::',96],['::ffff:0:0',96],['64:ff9b::',96],['100::',64],['2001::',32],['2001:db8::',32],['2002::',16],['fc00::',7],['fe80::',10],['ff00::',8]] as const) deniedV6.addSubnet(ip,bits,'ipv6');
export function isPublicAddress(address: string) {
 const family = isIP(address);
 return Boolean(family && !(family === 4 ? deniedV4 : deniedV6).check(address, family === 4 ? 'ipv4' : 'ipv6'));
}
export function classifyVideoUrl(value: string): 'direct'|'browser' {
 const url = new URL(value);
 if (!['https:','http:'].includes(url.protocol) || url.username || url.password) throw new Error('视频地址必须是无账号信息的 HTTP/HTTPS 链接');
 if (/\.(mp4|mov|webm|m4v)$/i.test(url.pathname)) return 'direct';
 // Query-signed CDN video endpoints without a filename can be handled directly.
 if (/(^|\.)(douyinvod.com|bytecdn.cn|byteimg.com)$/.test(url.hostname)) return 'direct';
 return 'browser';
}

/** Validate and pin DNS on every redirect; never forward cookies or authorization. */
export async function validatePublicVideoUrl(value: string) {
 const url = new URL(value); classifyVideoUrl(value);
 if (url.port && !['80','443'].includes(url.port)) throw new Error('视频下载地址端口不受支持');
 const hostname = url.hostname.replace(/^\[|\]$/g,'');
 const addresses = isIP(hostname) ? [{address:hostname,family:isIP(hostname)}] : await lookup(hostname,{all:true});
 if (!addresses.length || addresses.some(a => !isPublicAddress(a.address))) throw new Error('禁止下载本机或内网地址');
 return {url,pinned:addresses[0]};
}
export async function downloadPublicVideo(value: string, redirects = 0): Promise<Buffer> {
 return downloadPublicMedia(value, redirects, MAX_VIDEO_BYTES);
}
export async function downloadPlayerVideo(value: string, referer: string, userAgent: string): Promise<Buffer> {
 const origin = new URL(referer);
 if(origin.protocol!=='https:' || origin.hostname!=='www.douyin.com')throw new Error('播放器来源不受支持');
 // No cookies/authorization leave the browser. Signed media URLs still undergo
 // DNS pinning, redirect validation, bounded streaming and completeness checks.
 return downloadPublicMedia(value,0,MAX_VIDEO_BYTES,AbortSignal.timeout(120000),undefined,
  {Referer:origin.href,'User-Agent':userAgent});
}
export async function downloadPublicImage(value: string, allowUrl?: (url: URL) => boolean): Promise<Buffer> {
 return downloadPublicMedia(value, 0, MAX_POSTER_BYTES, AbortSignal.timeout(10000), allowUrl);
}
async function downloadPublicMedia(value: string, redirects: number, maxBytes: number, signal?: AbortSignal, allowUrl?: (url: URL) => boolean, headers?: Record<string,string>): Promise<Buffer> {
 if (redirects > 5) throw new Error('视频下载重定向次数过多');
 signal?.throwIfAborted();
 if (allowUrl && !allowUrl(new URL(value))) throw new Error('图片来源域名不在允许范围内');
 const {url,pinned}=await validatePublicVideoUrl(value);
 return new Promise<Buffer>((resolve,reject) => {
  const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
   signal,
   headers: {'User-Agent':'Longdao-Material-Downloader/1.0','Accept':'video/*,image/*,application/octet-stream',...headers},
   lookup: (_host, options, cb) => { if (options.all) cb(null,[{address:pinned.address,family:pinned.family}]); else cb(null,pinned.address,pinned.family); },
  }, res => {
   const status = res.statusCode ?? 0;
   const location = res.headers.location;
   if ([301,302,303,307,308].includes(status) && location) {
    res.resume();
    Promise.resolve().then(() => downloadPublicMedia(new URL(location,url).href,redirects+1,maxBytes,signal,allowUrl,headers)).then(resolve,reject);
    return;
   }
   if (status < 200 || status >= 300) { res.resume(); reject(new Error('视频下载失败，HTTP '+status)); return; }
   let rangeSize:number|undefined;
   if(status===206) {
    const range=/^bytes 0-(\d+)\/(\d+)$/.exec(String(res.headers['content-range']??''));
    if(!range || Number(range[1])+1!==Number(range[2])) {res.destroy();reject(new Error('拒绝不完整的分段视频'));return;}
    rangeSize=Number(range[2]);
    if(rangeSize>maxBytes){res.destroy();reject(new Error('媒体文件超过大小限制'));return;}
   }
   if (Number(res.headers['content-length'] ?? 0) > maxBytes || /text\/|application\/(json|x-mpegurl|vnd.apple.mpegurl)/i.test(res.headers['content-type'] ?? '')) { res.destroy(); reject(new Error('返回的不是视频文件或文件超过 250MB')); return; }
   const chunks: Buffer[]=[]; let size=0;
   res.on('data',(chunk:Buffer)=>{ size+=chunk.length; if(size>maxBytes) res.destroy(new Error('媒体文件超过大小限制')); else chunks.push(chunk); });
   res.on('error',reject);
   res.on('end',()=>{ const expected=Number(res.headers['content-length'] ?? rangeSize ?? size); if (!size || size!==expected || (rangeSize!==undefined&&size!==rangeSize)) reject(new Error('下载文件为空或未下载完整')); else resolve(Buffer.concat(chunks)); });
  });
  const timer=setTimeout(()=>req.destroy(new Error('视频下载超时')),120000);
  req.on('close',()=>clearTimeout(timer)); req.on('error',reject); req.end();
 });
}

function run(binary:string,args:string[],timeout:number):Promise<string> {
 return new Promise((resolve,reject)=>{
  const child=spawn(binary,args,{windowsHide:true}); let out='',error='';
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;child.kill();},timeout);
  child.stdout.on('data',(c:Buffer)=>{out=(out+c.toString()).slice(-1000000);});
  child.stderr.on('data',(c:Buffer)=>{error=(error+c.toString()).slice(-4000);});
  child.on('error',()=>{clearTimeout(timer);reject(new VideoToolError('VIDEO_TOOL_UNAVAILABLE',basename(binary)));});
  child.on('close',code=>{clearTimeout(timer);if(timedOut)reject(new VideoToolError('VIDEO_TOOL_TIMEOUT',basename(binary)));else if(code===0)resolve(out);else reject(new Error('视频文件损坏或无法解码：'+error.slice(-500)));});
 });
}
const verifyEnvironment = createVideoEnvironmentVerifier({ run });
// Ingest can run alongside the collection browser in a memory-limited container.
const ingestDecodeArgs = ['-threads', '2', '-filter_threads', '1'];
export async function verifyIngestEnvironment() {
 await verifyEnvironment({ffmpeg:process.env.FFMPEG_PATH?.trim()||'ffmpeg',ffprobe:process.env.FFPROBE_PATH?.trim()||'ffprobe'});
}
export async function inspectVideoFile(buffer:Buffer, options: { requireCompatible?: boolean } = {}) {
 if (!buffer.length || buffer.length>MAX_VIDEO_BYTES) throw new Error('视频文件为空或超过 250MB');
 const directory=await mkdtemp(join(tmpdir(),'longdao-ingest-'));
 try {
  const input=join(directory,'source.bin'); await writeFile(input,buffer);
  const info=JSON.parse(await run(process.env.FFPROBE_PATH?.trim()||'ffprobe',['-v','error','-protocol_whitelist','file,pipe','-show_streams','-show_format','-of','json',input],30000));
  const video=info.streams?.find((s:{codec_type:string})=>s.codec_type==='video');
  const duration=Number(info.format?.duration ?? video?.duration);
  if (!video || !Number.isFinite(duration) || duration<=0 || duration>600 || !video.width || !video.height || video.width>4096 || video.height>4096) throw new Error('文件没有有效视频轨道，或时长超过 10 分钟、分辨率超过 4096');
  await run(process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-v','error','-xerror',...ingestDecodeArgs,'-protocol_whitelist','file,pipe','-i',input,'-map','0:v:0','-map','0:a?','-f','null','-'],120000);
  let output=buffer;
  const audio=info.streams?.find((s:{codec_type:string})=>s.codec_type==='audio');
  if (!String(info.format?.format_name).includes('mp4') || video.codec_name!=='h264' || video.pix_fmt!=='yuv420p' || (audio && audio.codec_name!=='aac')) {
   if (options.requireCompatible) throw new Error('该视频需要转码后才能复用，请先在素材库完成兼容格式入库（MP4 / H.264 / AAC）');
   const path=join(directory,'readable.mp4');
   await run(process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-v','error','-y',...ingestDecodeArgs,'-protocol_whitelist','file,pipe','-i',input,'-map','0:v:0','-map','0:a:0?','-c:v','libx264','-threads:v','2','-preset','veryfast','-crf','23','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',path],180000);
   if((await stat(path)).size>MAX_VIDEO_BYTES)throw new Error('转换后的视频超过 250MB');
   output=await readFile(path);
  }
  return {buffer:output,byteSize:output.length,width:Number(video.width),height:Number(video.height),durationSeconds:duration,checksum:createHash('sha256').update(output).digest('hex'),mimeType:'video/mp4' as const};
 } finally { await rm(directory,{recursive:true,force:true}); }
}

/** Preserve the collected cover when available; fall back to a decoded video frame. */
export async function extractVideoPoster(buffer: Buffer, sourceCoverUrl?: string) {
 const directory=await mkdtemp(join(tmpdir(),'longdao-poster-'));
 try {
  const output=join(directory,'poster.jpg');
  let source:'original-cover'|'video-frame'='video-frame';
  const render=async(input:string)=>{
   await run(process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-v','error','-y',...ingestDecodeArgs,'-protocol_whitelist','file,pipe','-i',input,'-map','0:v:0','-frames:v','1','-vf',"scale=w='min(1280,iw)':h=-2",'-threads:v','1','-q:v','3',output],30000);
  };
  if(sourceCoverUrl) {
   try {
    const image=await downloadPublicMedia(sourceCoverUrl,0,MAX_POSTER_BYTES);
    // Only allow image containers, never playlists or documents referencing external files.
    if(!(image.subarray(0,3).equals(Buffer.from([255,216,255])) || image.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || (image.toString('ascii',0,4)==='RIFF' && image.toString('ascii',8,12)==='WEBP')))throw new Error('封面不是支持的图片');
    const input=join(directory,'cover.bin');await writeFile(input,image);await render(input);source='original-cover';
   } catch { /* Expiring source links must not prevent video ingestion. */ }
  }
  if(source==='video-frame') {const input=join(directory,'source.mp4');await writeFile(input,buffer);await render(input);}
  const info=await stat(output);
  if(!info.size || info.size>MAX_POSTER_BYTES)throw new Error('视频封面为空或超过 8MB');
  const poster=await readFile(output);
  const probe=JSON.parse(await run(process.env.FFPROBE_PATH?.trim()||'ffprobe',['-v','error','-show_streams','-of','json',output],10000));
  return {buffer:poster,byteSize:poster.length,mimeType:'image/jpeg' as const,width:Number(probe.streams[0].width),height:Number(probe.streams[0].height),source,checksum:createHash('sha256').update(poster).digest('hex')};
 } finally { await rm(directory,{recursive:true,force:true}); }
}
