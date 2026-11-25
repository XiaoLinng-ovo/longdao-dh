import { useEffect, useState } from 'react';
import { useOptionalAuthSession } from '../../features/auth/auth-session';
import { useGlobalStore } from '../../app/providers/global-store';
import { apiBaseUrl } from '../../services/api-config';

export function useResourceScope(){
  const auth=useOptionalAuthSession(),workspace=useGlobalStore(state=>state.currentWorkspace?.id);
  return JSON.stringify([auth?.session?.id,auth?.session?.workspaceId,workspace]);
}

/** One bounded lookup per result set, never one request per card. */
export function useSavedResourceAssets(ids:string[],enabled=true){
  const scope=useResourceScope(),key=JSON.stringify([...new Set(ids)].sort());
  const [saved,setSaved]=useState<{key:string;scope:string;ids:Set<string>}>({key:'',scope:'',ids:new Set()});
  useEffect(()=>{
    const list=JSON.parse(key) as string[],controller=new AbortController();
    if(!enabled||!list.length)return;
    void (async()=>{
      const found:string[]=[];
      for(let start=0;start<list.length;start+=100){
        const response=await fetch(apiBaseUrl.replace(/\/$/,'')+'/api/v1/resource-center/asset-status',{
          method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:list.slice(start,start+100)}),signal:controller.signal});
        if(!response.ok)throw Error('STATUS_UNAVAILABLE');
        const result=await response.json() as {data:{savedAssetIds:string[]}};
        found.push(...result.data.savedAssetIds);
      }
      if(!controller.signal.aborted)setSaved({key,scope,ids:new Set(found)});
    })().catch(()=>undefined);
    return()=>controller.abort();
  },[key,scope,enabled]);
  return saved.key===key&&saved.scope===scope?saved.ids:new Set<string>();
}

