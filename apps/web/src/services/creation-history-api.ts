import { billingRequest } from './billing-api';
import type { FissionBatch } from './fission-batch-api';

export type HistoryPage<T> = { items:T[];total:number;pageInfo:{page:number;pageSize:number;hasNextPage:boolean;hasPreviousPage:boolean;totalPages:number} };
export type CreationRecord = {id:string;name:string;kind:'product'|'recreation';status:string;itemCount:number;planned:number;completed:number;failed:number;
  createdAt:string;lastActivity:string;archivedAt:string|null;copiedFromBatchId:string|null;hasActiveTasks:boolean};
export type CreationAttempt = {id:string;stage:string;variant:number;revision:number;position:number;reused:boolean;status:string;progress:number;errorCode:string|null;error:string|null;createdAt:string;updatedAt:string};
export type HistoryFilters = {page?:number;pageSize?:number;q?:string;kind?:string;status?:string;archived?:boolean;from?:string;to?:string};
export type CreationPreparation={id:string;name:string;imageCount:number;videoCount:number;updatedAt:string};
const path=(id:string)=>'fission-batches/'+encodeURIComponent(id);
const params=(input:Record<string,unknown>)=>new URLSearchParams(Object.entries(input).filter(([,value])=>value!==undefined&&value!=='').map(([key,value])=>[key,String(value)])).toString();
export const creationHistoryApi = {
  preparations:(page=1)=>billingRequest<HistoryPage<CreationPreparation>>('creation-preparations?'+params({page,pageSize:20})),
  list:(filters:HistoryFilters={})=>billingRequest<HistoryPage<CreationRecord>>('creation-history?'+params(filters)),
  metadata:(id:string,body:{title?:string;archived?:boolean})=>billingRequest<{id:string}>(path(id)+'/metadata',body,'PATCH'),
  remove:(id:string)=>billingRequest<{id:string}>(path(id),{},'DELETE'),
  copy:(id:string,requestKey:string)=>billingRequest<FissionBatch>(path(id)+'/copy',{requestKey}),
  attempts:(id:string,page=1)=>billingRequest<HistoryPage<CreationAttempt>>(path(id)+'/history?'+params({page,pageSize:20})),
};
export const creationStatus:Record<string,string>={draft:'草稿',waiting:'待确认 / 待继续',running:'执行中',partial:'部分完成',failed:'失败',completed:'已完成',paused:'已暂停',stopped:'已停止'};
export const creationPath=(id:string,kind:'product'|'recreation'='product')=>(kind==='recreation'?'/recreation':'')+'/content-fission/batches/'+encodeURIComponent(id);
