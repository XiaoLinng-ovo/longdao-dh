import { billingRequest } from './billing-api';
import { apiBaseUrl } from './api-config';

export const capabilityLabels = {storyboard:'脚本 / 分镜',video_analysis:'视频画面分析',video_generation:'视频生成',transcript_proofread:'转写校对',reference_image_edit:'图片优化'} as const;
export type Capability=keyof typeof capabilityLabels;
export type ModelEntry={model:string;capabilities:Capability[];enabled?:boolean};
export type EnterpriseAiConfig={id:string;name:string;model:string;hasApiKey:boolean;keySuffix:string;enabled:boolean;revision:number;runtimeRevision:number;lastDetectedAt:string|null;lastDetection:{durationMs:number;total:number;modelListed:boolean}|null;validations:Partial<Record<Capability,{status:string;at:string}>>};
export type EnterpriseAiBinding={capability:Capability;configId:string|null;revision:number;model:string;configName:string;status:'unbound'|'disabled'|'incomplete'|'incompatible'|'validated'|'pending'|'failed';ready:boolean};
export type EnterpriseAi={baseUrl:string;enabled:boolean;revision:number;catalog:ModelEntry[];configs:EnterpriseAiConfig[];capabilities:EnterpriseAiBinding[]};
export type EnterpriseModelProbe={durationMs:number;total:number;items:ModelEntry[];unreviewed:string[];disabled:string[]};
export type Enterprise={id:string;name:string;status:string;workspaceId:string;memberCount:number};
export type Member={id:string;userId:string;email:string;displayName:string;role:string;status:string;accountStatus:string;canUsePlatform?:boolean};
export type Invitation={id:string;email:string|null;role:string;expiresAt:string;usedAt?:string;revokedAt?:string;code?:string;webOrigin?:string|null};
export type InvitationPreview={enterpriseName:string;email:string|null;role:string;expiresAt:string;status:'pending'|'accepted'|'expired'|'revoked'|'suspended';accountMode:'new'|'existing'|'authenticated';sessionEmail:string|null;sessionMatches:boolean;alreadyMember:boolean;accountConflict:boolean;platformAccount:boolean};
export type SpeechPolicy={enabled:boolean;asrSeconds:number;ocrSeconds:number;ttsCharacters:number};
export type Usage={policy:SpeechPolicy;speech:Array<{operation:string;status:string;units:number;jobs:number}>;tasks:Array<{userId:string;taskType:string;status:string;count:number}>;audits:Array<{id:string;actorId:string;action:string;resource:string;createdAt:string}>};
export type Account={id:string;email:string;displayName:string;status:string;isPlatformAdmin:boolean;enterpriseName:string|null};
export const enterpriseRequest=billingRequest;
export const inviteUrl=(invitation:Invitation)=>`${invitation.webOrigin??window.location.origin}/join-enterprise#${new URLSearchParams({code:invitation.code??''})}`;
export function parseInvitationCode(value:string) {
  const input=value.trim();
  if(/^[A-Za-z0-9_-]{32,100}$/.test(input)) return input;
  try {
    const url=new URL(input);
    if(!['http:','https:'].includes(url.protocol)||url.pathname!=='/join-enterprise') return '';
    const code=new URLSearchParams(url.hash.slice(1)).get('code')??'';
    return /^[A-Za-z0-9_-]{32,100}$/.test(code)?code:'';
  } catch { return ''; }
}
export const invitationStatus=(invitation:Invitation)=>invitation.usedAt?'accepted':invitation.revokedAt?'revoked':new Date(invitation.expiresAt).getTime()<=Date.now()?'expired':'pending';
export const invitationStatusLabel={pending:'待接受',accepted:'已接受',expired:'已过期',revoked:'已撤销'} as const;
export class AuthRequestError extends Error {
  constructor(message:string,public readonly status:number,public readonly code?:string){super(message);}
}
export async function authRequest<T=unknown>(path:string,body?:unknown,method='POST'):Promise<T> {
  const csrf=document.cookie.split(';').map(s=>s.trim()).find(s=>s.startsWith('ld_csrf='))?.slice(8);
  const response=await fetch(`${apiBaseUrl.replace(/\/$/,'')}/api/auth/${path}`,{method,credentials:'include',headers:{'Content-Type':'application/json',...(csrf?{'x-csrf-token':decodeURIComponent(csrf)}:{})},body:JSON.stringify(body)});
  const result=await response.json();
  if(!response.ok||result.error) throw new AuthRequestError(result.error?.message??'请求失败',response.status,result.error?.code);
  return result.data;
}
