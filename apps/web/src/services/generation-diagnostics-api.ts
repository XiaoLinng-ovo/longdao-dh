import { billingRequest } from './billing-api';
export const diagnosticStatuses: Record<string,string> = { pending:'待核查',processing:'处理中',resolved:'已处理',deferred:'暂不处理' };
export type DiagnosticTask = {
  id:string;workspaceId:string;workspaceName:string;userId:string|null;userName:string;type:string;status:string;progress:number;
  productName:string;videoTitle:string;provider:string;model:string;errorCode:string;errorMessage:string;updatedAt:string;
  handling:string;assigneeId:string|null;assigneeName:string;version:number;taskRevision:string;attempt:Record<string,string|number>;
};
export type DiagnosticDetail = DiagnosticTask & { providerRequestId:string;retryCount:number;transitionMode:string|null;durationSeconds:number|null;
  usage:Record<string,number>;recovery:string;
  structuredGeneration?: { pendingScript:boolean;completedScripts:number;lastAuditRecovery?:{variant:number;attempt:number}|null;stages:Array<{variant:number;stage:string;used:number;limit:number;failed:number;formatFailures:number;uncertain:number;paths:string[]}> };
  shots:Array<{variant:number;shot:number;providerJobId:string;assetId:string|null;assetStatus:string|null;deleted:boolean;bindingInvalid:boolean;
    binding:null|{version:string;mode:string;predecessor:null|{shotIndex:number;assetId:string;videoSha256:string;tailFrameSha256:string}}}>;
  history:Array<{id:string;status:string;actor:string;assigneeId:string|null;note:string;createdAt:string;taskRevision:string}>;
  events:Array<{action:string;fromStatus:string;toStatus:string;createdAt:string}>;appeals:Array<{id:string;status:string}>;
};
export type DiagnosticPage = {items:DiagnosticTask[];total:number;pageInfo:{page:number;hasNextPage:boolean;hasPreviousPage:boolean}};
export type DiagnosticOptions = {workspaces:Array<{id:string;name:string}>;users:Array<{id:string;name:string;workspaceId:string}>;admins:Array<{id:string;name:string}>};
export const diagnosticsApi = {
  list:(filters:Record<string,string|number>)=>billingRequest<DiagnosticPage>('platform/generation-diagnostics?'+new URLSearchParams(Object.entries(filters).filter(([,v])=>v!=='').map(([k,v])=>[k,String(v)]))),
  options:()=>billingRequest<DiagnosticOptions>('platform/generation-diagnostics/options'),
  get:(id:string)=>billingRequest<DiagnosticDetail>('platform/generation-diagnostics/'+encodeURIComponent(id)),
  save:(id:string,body:{status:string;assigneeId:string|null;note:string;version:number;requestKey:string;taskRevision:string})=>billingRequest<{saved:boolean}>('platform/generation-diagnostics/'+encodeURIComponent(id)+'/events',body),
};
