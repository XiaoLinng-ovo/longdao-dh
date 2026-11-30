import {billingRequest} from './billing-api';
import type {RequestIdentity} from './request-identity';

export type NativeVideoSelection={sourceConfigId:string;sourceRevision:number;bindingRevision:number;enterpriseRevision:number};
export type NativeVideoAuthorization=NativeVideoSelection&{enabled:boolean;compatibilitySha256:string;outboundAuthorizationSha256:string;validUntil:string};
export type NativeVideoAuthorizationSettings={version:1;workspaceId:string;revision:number;protocol:'dashscope-video-url-v1';
  evidenceAuthenticityVerified:false;continuousMotionVerified:false;automaticEnrollment:false;
  selection:(NativeVideoSelection&{name:string;model:string})|null;authorization:NativeVideoAuthorization|null};
export type NativeVideoAuthorizationCommand=({enabled:true;expectedRevision:number;acknowledged:true}&Omit<NativeVideoAuthorization,'enabled'>)|{enabled:false;expectedRevision:number};
export type NativeVideoAuthorizationSaved={version:1;workspaceId:string;revision:number;enabled:boolean};
const endpoint='enterprise/ai/native-video-authorization';
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const positive=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const selection=(value:unknown)=>record(value)&&typeof value.sourceConfigId==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.sourceConfigId)
  &&[value.sourceRevision,value.bindingRevision,value.enterpriseRevision].every(positive);
export function validateNativeVideoAuthorizationSettings(value:unknown,workspaceId:string):NativeVideoAuthorizationSettings{
  const v=value as NativeVideoAuthorizationSettings,a=v?.authorization,s=v?.selection;
  if(!record(v)||v.version!==1||v.workspaceId!==workspaceId||v.protocol!=='dashscope-video-url-v1'
    ||v.evidenceAuthenticityVerified!==false||v.continuousMotionVerified!==false||v.automaticEnrollment!==false
    ||!Number.isSafeInteger(v.revision)||v.revision<0||(a===null?v.revision!==0:v.revision<1)
    ||s!==null&&(!selection(s)||![s.name,s.model].every(text=>typeof text==='string'&&text.length>0&&text.length<=512))
    ||a!==null&&(!selection(a)||typeof a.enabled!=='boolean'||![a.compatibilitySha256,a.outboundAuthorizationSha256].every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))
      ||typeof a.validUntil!=='string'||!Number.isFinite(Date.parse(a.validUntil))))throw new Error('视频语义授权版本或工作空间不匹配，请刷新后重试');
  return v;
}
export const nativeVideoAuthorizationApi={
  get:(identity:RequestIdentity)=>billingRequest<NativeVideoAuthorizationSettings>(endpoint,undefined,'GET',{identity,timeoutMs:30000}),
  save:(value:NativeVideoAuthorizationCommand,identity:RequestIdentity)=>billingRequest<NativeVideoAuthorizationSaved>(endpoint,value,'PUT',{identity,timeoutMs:30000}),
};
