import { recordMonitor, type MonitorEvent } from '../infrastructure/platform-monitor.js';

const stages = new Set(['preview-start','preview-ready','before-click','cdp-start','cdp-progress','verify-start','preview-verified','archived','media-tool','pre-click-error','preview-error','download-error','verify-error']);
// The collector's existing diagnostic lines contain only state, codes and counts. Do not retain arbitrary stderr.
export function parseBuyinMonitorLine(line:string): Omit<MonitorEvent,'taskId'> | undefined {
  const structured = line.match(/^\[monitor-browser\] (\{.{1,2000}\})$/);
  if(structured) {
    try {
      const details=JSON.parse(structured[1]!);
      const failed=details.status==='failed';
      const smaller=typeof details.outerWidth==='number'&&typeof details.screenWidth==='number'&&details.outerWidth<details.screenWidth-30;
      return {category:'browser',module:'buyin-collector',stage:'window',severity:failed?'warning':smaller?'warning':'info',
        code:failed?'BROWSER_METRICS_UNAVAILABLE':smaller?'BROWSER_WINDOW_NOT_FULL_WIDTH':'BROWSER_METRICS',details,
        ...(smaller&&!failed?{message:'Chromium 窗口宽度小于虚拟屏幕。',suggestion:'核对 Chromium 的启动窗口参数及远程画面的 framebuffer；远程缩放不会增大服务器端窗口。'}:{})};
    } catch {return;}
  }
  const match=line.match(/^\s*\[插件(?:核对|下载)\] (?:video=(\d{10,25}) )?stage=([a-z-]+)(.*)$/);
  if(!match||!stages.has(match[2]!)) return;
  const [,videoId,stage,rest]=match;
  const fields:Record<string,unknown>={};
  let reason:string|undefined;
  for(const item of rest!.matchAll(/\b([a-zA-Z]+)=([a-zA-Z0-9_.-]+)/g)) {
    const [,key,value]=item;
    if(key==='reason')reason=value;
    else if(['samples','readyState','networkState','mediaCode','hasSource','players','matches','position','previewSeconds','fileSeconds','pageNumber','candidates','completed','files','bytes','receivedBytes','totalBytes','exitCode','limitSeconds','errno'].includes(key!)) {
      if(/^\d+(?:\.\d+)?$/.test(value!))fields[key!]=Number(value);
    } else if(['state','association','tool'].includes(key!)) fields[key!]=value;
  }
  // Per-video failure notifications carry the richer diagnosis; keep this as stage evidence.
  return { category:stage!.startsWith('preview')||stage==='before-click'||stage==='pre-click-error'?'browser':'file',module:'buyin-collector',videoId,
    stage:stage!,code:reason??stage!,severity:reason?'warning':'info',details:fields };
}

export const buyinMonitor=(taskId:string,event:Omit<MonitorEvent,'taskId'|'module'>)=>recordMonitor({...event,taskId,module:'buyin-collector'});
