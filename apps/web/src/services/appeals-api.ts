import {billingRequest} from './billing-api';
export const appealStatuses:Record<string,string>={pending:'待受理',processing:'处理中','needs-info':'待补充','awaiting-confirmation':'待确认',resolved:'已解决',rejected:'已驳回',withdrawn:'已撤回'};
export const appealCategories:Record<string,string>={billing:'扣费疑问',generation:'生成失败',partial:'部分完成',playback:'无法播放',content:'内容不符',other:'其他'};
export type AppealSummary={id:string;taskId:string;category:string;status:string;version:number;assigneeId:string|null;createdAt:string;updatedAt:string};
export type AppealDetail=AppealSummary&{description:string;canManageFinance?:boolean;canAccessTask:boolean;taskLink:string|null;batch:{batchId:string;itemId:string}|null;feeMode:'manual';
  events:Array<{id:string;action:string;message:string;public:boolean;createdAt:string}>;
  attachments:Array<{eventId:string;assetId:string}>;
  usage:Array<{id:string;status:string;amount:string;unit:string;verifiedAt:string;attempt_key?:string;compute_account?:string;provider_job_id?:string;ledger_id?:string;evidence_reference?:string}>;
  adjustments:Array<{id:string;usageId:string;amount:string;status:string;note:string;updatedAt:string;externalReference?:string;requestKey?:string}>;
  evidence?:{capturedAt:string;task:Record<string,unknown>;shots:Array<{variant:number;shot:number;providerJobId:string;assetId:string|null;status:string|null;deleted:boolean}>;events:unknown[];attempt:Record<string,unknown>;storyboard:unknown;fee:unknown};
  evidenceHistory?:Array<{id:string;createdAt:string;evidence:unknown}>};
export type NotificationPage={items:Array<{id:string;appealId:string;title:string;readAt:string|null;createdAt:string}>;total:number;unread:number;page:number};
const base=(admin=false)=>admin?'platform/generation-appeals':'my/appeals';
export const appealsApi={
  anomalies:()=>billingRequest<{items:Array<{id:string;taskId:string;reason:string;detectedAt:string;appealId:string|null}>}>('platform/generation-anomalies'),
  list:(admin=false,filters:Record<string,string|number>={})=>billingRequest<{items:AppealSummary[];total:number;page:number}>(base(admin)+'?'+new URLSearchParams(Object.entries(filters).filter(([,v])=>v!=='').map(([k,v])=>[k,String(v)])).toString()),
  get:(id:string,admin=false)=>billingRequest<AppealDetail>(base(admin)+'/'+encodeURIComponent(id)),
  create:(taskId:string,category:string,description:string,requestKey:string,attachmentIds:string[]=[])=>billingRequest<AppealDetail>('my/appeals',{taskId,category,description,requestKey,attachmentIds}),
  event:(id:string,admin:boolean,body:{action:string;message:string;version:number;requestKey:string;attachmentIds?:string[]})=>billingRequest<AppealDetail>(base(admin)+'/'+encodeURIComponent(id)+'/events',body),
  notifications:(page=1,filter='all')=>billingRequest<NotificationPage>('my/notifications?page='+page+'&filter='+filter),
  read:(id?:string)=>billingRequest('my/notifications/read',id?{id}:{all:true}),
  usage:(id:string,body:Record<string,unknown>)=>billingRequest(base(true)+'/'+id+'/usage',body),
  adjustment:(id:string,body:Record<string,unknown>)=>billingRequest(base(true)+'/'+id+'/adjustments',body),
};

