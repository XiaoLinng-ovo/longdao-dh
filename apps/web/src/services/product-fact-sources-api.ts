import {billingRequest} from './billing-api';
import type {RequestIdentity} from './request-identity';

export type ProductFactSource={id:string;sourceKind:'catalog'|'authorized-document'|'first-party';sourceRef:string;allowedSkuKeys:string[];allowedAttributes:string[];expiresAt:string;status:'active'|'revoked';revision:number;sequence:number};
export type ProductSourceResult={id:string;sourceId:string;sourceRevision:number;sequence:number;imported:{factKey:string;id:string;revision:number}[];revoked:string[];reused:boolean};
const path=(productId:string)=>'products/'+encodeURIComponent(productId)+'/fact-sources';
const options=(identity?:RequestIdentity)=>({identity,timeoutMs:30000});
export const productFactSourcesApi={
  list:(productId:string,identity?:RequestIdentity)=>billingRequest<{sources:ProductFactSource[];canEdit:boolean}>(path(productId),undefined,'GET',options(identity)),
  save:(productId:string,source:ProductFactSource,identity?:RequestIdentity)=>billingRequest<{source:ProductFactSource}>(path(productId)+'/'+encodeURIComponent(source.id),{
    sourceKind:source.sourceKind,sourceRef:source.sourceRef,allowedSkuKeys:source.allowedSkuKeys,allowedAttributes:source.allowedAttributes,
    expiresAt:source.expiresAt,status:source.status,expectedRevision:source.revision},'PUT',options(identity)),
  ingest:(productId:string,sourceId:string,body:Record<string,unknown>,identity?:RequestIdentity)=>billingRequest<ProductSourceResult>(path(productId)+'/'+encodeURIComponent(sourceId)+'/ingestions',body,'POST',options(identity)),
};
