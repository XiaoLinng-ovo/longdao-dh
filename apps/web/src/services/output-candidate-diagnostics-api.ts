import { billingRequest,BillingRequestError } from './billing-api';
import { apiBaseUrl } from './api-config';
import { captureRequestIdentity,type RequestIdentity } from './request-identity';

export type OutputCandidateDiagnostic={id:string;taskId:string;variantIndex:number;decision:string;createdAt:string;published:boolean;canPreview:boolean;taskStatus:string};
export type OutputCandidatePage={items:OutputCandidateDiagnostic[];total:number;pageInfo:{page:number;hasNextPage:boolean;hasPreviousPage:boolean}};
export const outputCandidateDiagnosticsApi={
  list:(page:number,days:number,identity?:RequestIdentity)=>billingRequest<OutputCandidatePage>('fission-pipeline/output-candidates?page='+page+'&pageSize=10&days='+days,undefined,'GET',{identity,timeoutMs:30000}),
  preview:async(id:string,identity?:RequestIdentity):Promise<Blob>=>{
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))throw new Error('候选编号无效');
    const context=captureRequestIdentity(identity),headers=new Headers({'content-type':'application/json'});
    if(context.identity){headers.set('x-expected-user-id',context.identity.userId);headers.set('x-expected-workspace-id',context.identity.workspaceId??'none');}
    const csrf=document.cookie.split(';').map(value=>value.trim()).find(value=>value.startsWith('ld_csrf='));
    if(csrf)headers.set('x-csrf-token',decodeURIComponent(csrf.slice(8)));
    const controller=new AbortController(),timer=window.setTimeout(()=>controller.abort(),60000);
    try{
      const response=await fetch(apiBaseUrl.replace(/\/$/,'')+'/api/v1/fission-pipeline/output-candidates/'+id+'/preview',{
        method:'POST',credentials:'include',headers,body:JSON.stringify({purpose:'quality-diagnosis'}),signal:controller.signal});
      context.assertCurrent();
      if(!response.ok){const error=await response.json().catch(()=>null);throw new BillingRequestError(error?.error?.message??'候选预览读取失败',response.status,error?.error?.code);}
      if(response.headers.get('content-type')?.split(';')[0]!=='video/mp4'||!response.body)throw new Error('候选预览格式无效');
      const reader=response.body.getReader(),parts:ArrayBuffer[]=[];let size=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;context.assertCurrent();size+=value.byteLength;
        if(size>300*1024*1024)throw new Error('候选预览文件过大');parts.push(new Uint8Array(value).buffer);}}
      finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      context.assertCurrent();if(!size)throw new Error('候选预览文件为空');
      return new Blob(parts,{type:'video/mp4'});
    }finally{window.clearTimeout(timer);}
  },
};
