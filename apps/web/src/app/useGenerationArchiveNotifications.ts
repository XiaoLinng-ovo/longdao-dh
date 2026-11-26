import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { resourceCenterApi, resourceCenterKey } from '../services/resource-center-api';
import type { NotificationOptions } from './usePlatformState';

const eventName='resource-center:watch-generation';
export function watchGenerationArchive(id:string,scope:string,newTask=false){window.dispatchEvent(new CustomEvent(eventName,{detail:{id,scope,newTask}}));}

/** Watch only tasks observed live as active. Historical completed tasks never start a watcher. */
export function useGenerationArchiveNotifications(scope:string,notify:(message:string,options?:NotificationOptions)=>void){
  const cache=useQueryClient(),current=useRef(scope),notifyRef=useRef(notify);current.current=scope;notifyRef.current=notify;
  useEffect(()=>{
    if(!scope)return;
    const storageKey='generation-archive-watch-v1:'+scope;
    const jobs=new Map<string,{ready:Set<string>|null;controller:AbortController;timer?:ReturnType<typeof setTimeout>;terminal:number;errors:number;started:number;failureReported:boolean}>();
    const persist=()=>{try{sessionStorage.setItem(storageKey,JSON.stringify([...jobs].map(([id,job])=>({id,ready:job.ready?[...job.ready]:null,started:job.started,failureReported:job.failureReported}))));}catch{/* Storage can be disabled; live task discovery still works. */}};
    const failed=(id:string,message:string)=>notifyRef.current(message,{duration:3500,tone:'error',dedupeKey:'generation:'+id+':'+message});
    const listen=(event:Event)=>{
      const {id,scope:requested,newTask,restored}=(event as CustomEvent<{id:string;scope:string;newTask?:boolean;restored?:{ready:string[]|null;started:number;failureReported:boolean}}>).detail;
      if(requested!==scope||current.current!==scope||jobs.has(id)||jobs.size>=64)return;
      const job={ready:newTask?new Set<string>():null as Set<string>|null,controller:new AbortController(),timer:undefined as ReturnType<typeof setTimeout>|undefined,terminal:0,errors:0,started:Date.now(),failureReported:false};jobs.set(id,job);
      if(restored){job.ready=restored.ready?new Set(restored.ready):null;job.started=restored.started;job.failureReported=restored.failureReported;}
      persist();
      const read=async()=>{
        try{
          const result=await resourceCenterApi.generation(id,job.controller.signal);
          if(job.controller.signal.aborted||current.current!==scope)return;
          const added=result.items.filter(item=>job.ready&&!job.ready.has(item.id));
          if(added.length){notifyRef.current(String(added.length)+' 条生成视频已保存到资源中心',{duration:3500});void cache.invalidateQueries({queryKey:resourceCenterKey});}
          job.ready??=new Set<string>();
          for(const item of result.items)job.ready.add(item.id);
          job.errors=0;
          if(result.status==='failed'&&!job.failureReported){job.failureReported=true;failed(id,(result.savedCount??result.items.length)>0?'视频任务未全部完成，已保存的部分成片仍可使用；请在生成任务中查看原因':'视频生成失败，请在生成任务中查看原因');}
          persist();
          if(!['queued','running'].includes(result.status)&&++job.terminal>=60){
            if(result.status==='succeeded'&&!result.items.length&&!['saved','expired'].includes(result.outputState??''))failed(id,'生成任务已完成，但未确认资源入库，请在归档检查中查看');
            jobs.delete(id);persist();return;
          }
        }catch{if(job.controller.signal.aborted||current.current!==scope)return;if(++job.errors>=10){failed(id,'生成结果归档状态读取失败，请在资源中心重新检查');jobs.delete(id);persist();return;}}
        if(Date.now()-job.started>2*60*60*1000){failed(id,'生成结果状态检查已超时，请在生成任务中查看进度');jobs.delete(id);persist();return;}
        job.timer=setTimeout(()=>void read(),3000);
      };
      void read();
    };
    window.addEventListener(eventName,listen);
    try{
      const saved:unknown=JSON.parse(sessionStorage.getItem(storageKey)??'[]');
      if(Array.isArray(saved))for(const row of saved.slice(0,64)){
        if(!row||typeof row.id!=='string'||typeof row.started!=='number'||row.started>Date.now()||Date.now()-row.started>2*60*60*1000
          ||!(row.ready===null||Array.isArray(row.ready)&&row.ready.length<=1000&&row.ready.every((id:unknown)=>typeof id==='string')))continue;
        listen(new CustomEvent(eventName,{detail:{id:row.id,scope,restored:row}}));
      }
    }catch{/* Ignore corrupt or unavailable session storage. */}
    const bootstrapController=new AbortController();
    const discover=async()=>{
      try{
        const active=await resourceCenterApi.activeGenerations(bootstrapController.signal);
        if(bootstrapController.signal.aborted||current.current!==scope)return;
        for(const item of active.items)listen(new CustomEvent(eventName,{detail:{id:item.id,scope}}));
      }catch{/* Discovery retries on the next bounded interval; task pages remain available. */}
    };
    void discover();
    const discoveryTimer=setInterval(()=>void discover(),60000);
    return()=>{bootstrapController.abort();clearInterval(discoveryTimer);window.removeEventListener(eventName,listen);for(const job of jobs.values()){job.controller.abort();clearTimeout(job.timer);}jobs.clear();};
  },[scope,cache]);
}
