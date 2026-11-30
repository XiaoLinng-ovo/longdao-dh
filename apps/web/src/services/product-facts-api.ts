import { billingRequest } from './billing-api';
import type { RequestIdentity } from './request-identity';

export type ProductFact={id:string;skuKey:string;attribute:string;value:string;unit:string;factText:string;
  sourceKind:'catalog'|'authorized-document'|'first-party'|'operator-confirmed';sourceRef:string;observedAt:string;validFrom:string;validUntil:string|null;
  dynamic:boolean;status:'candidate'|'verified'|'conflict'|'revoked';revision:number};
export const productFactsApi={
  list:(productId:string,identity?:RequestIdentity)=>billingRequest<{records:ProductFact[];canEdit:boolean}>('products/'+encodeURIComponent(productId)+'/fact-records',undefined,'GET',{identity,timeoutMs:30000}),
  save:(productId:string,fact:ProductFact,identity?:RequestIdentity)=>{
    const {id,revision}=fact;
    const body={skuKey:fact.skuKey,attribute:fact.attribute,value:fact.value,unit:fact.unit,factText:fact.factText,sourceKind:fact.sourceKind,sourceRef:fact.sourceRef,
      observedAt:fact.observedAt,validFrom:fact.validFrom,validUntil:fact.validUntil,dynamic:fact.dynamic,status:fact.status};
    return billingRequest<{id:string;revision:number}>('products/'+encodeURIComponent(productId)+'/fact-records/'+encodeURIComponent(id),{...body,expectedRevision:revision},'PUT',{identity,timeoutMs:30000});
  },
};
