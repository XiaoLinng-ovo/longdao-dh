import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { resourceCenterApi, resourceCenterKey } from '../services/resource-center-api';
import type { NotificationOptions } from './usePlatformState';

const watchEvent='resource-center:watch-snapshot';
type Watch={id:string;ready:number;scope:string};
export function watchSnapshotArchive(input:Watch) {
  const event=new CustomEvent<Watch>(watchEvent,{detail:input,cancelable:true});
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Only explicit operations in this app session are watched; historical reads never enqueue feedback. */
export function useSnapshotArchiveNotifications(scope:string,notify:(message:string,options?:NotificationOptions)=>void) {
  const cache=useQueryClient(),current=useRef(scope),notifyRef=useRef(notify);
  current.current=scope;notifyRef.current=notify;
  useEffect(()=>{
    if(!scope)return;
    const jobs=new Map<string,{ready:number;controller:AbortController;timer?:ReturnType<typeof setTimeout>;errors:number;started:number;reported:number}>();
    const failed=(id:string,message:string)=>notifyRef.current(message,{duration:3500,tone:'error',dedupeKey:'snapshot:'+id+':'+message});
    const listen=(event:Event)=>{
      const input=(event as CustomEvent<Watch>).detail;
      if(input.scope!==scope || current.current!==scope)return;
      event.preventDefault();
      const existing=jobs.get(input.id);
      if(existing){existing.ready=Math.max(existing.ready,input.ready);return;}
      if(jobs.size>=64){failed(input.id,'同时归档的快照较多，请稍后在资源中心检查结果');return;}
      const job={ready:input.ready,controller:new AbortController(),timer:undefined as ReturnType<typeof setTimeout>|undefined,errors:0,started:Date.now(),reported:0};
      jobs.set(input.id,job);
      const read=async()=>{
        if(job.controller.signal.aborted || current.current!==scope)return;
        try {
          const result=await resourceCenterApi.snapshot(input.id,job.controller.signal);
          if(job.controller.signal.aborted || current.current!==scope)return;
          const ready=result.items.filter(item=>item.archiveStatus==='ready').length;
          job.errors=0;
          if(ready>job.ready){
            notifyRef.current(String(ready-job.ready)+' 张快照图片已保存到资源中心',{duration:3500});
            job.ready=ready;void cache.invalidateQueries({queryKey:resourceCenterKey});
          }
          const failures=result.items.filter(item=>['failed','missing'].includes(item.archiveStatus)).length;
          if(failures>job.reported){failed(input.id,String(failures)+' 张快照图片保存失败或缺失，请在归档检查中查看');job.reported=failures;}
          if(!result.items.some(item=>item.archiveStatus==='pending')){jobs.delete(input.id);return;}
        } catch {
          if(job.controller.signal.aborted || current.current!==scope)return;
          if(++job.errors>=10){failed(input.id,'快照归档状态读取失败，请在资源中心重新检查');jobs.delete(input.id);return;}
        }
        if(Date.now()-job.started>2*60*60*1000){failed(input.id,'快照归档检查已超时，请在资源中心查看结果');jobs.delete(input.id);return;}
        job.timer=setTimeout(()=>void read(),3000);
      };
      void read();
    };
    window.addEventListener(watchEvent,listen);
    return()=>{window.removeEventListener(watchEvent,listen);for(const job of jobs.values()){job.controller.abort();clearTimeout(job.timer);}jobs.clear();};
  },[scope,cache]);
}
