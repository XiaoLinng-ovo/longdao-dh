import {createHash} from 'node:crypto';
import {HttpError} from './http.js';
import {requiresDatedProductEvidence} from './product-fact-pack.js';

export type FactSourceGrant={id:string;sourceKind:'catalog'|'authorized-document'|'first-party';sourceRef:string;allowedSkuKeys:string[];allowedAttributes:string[];expiresAt:string;status:'active'|'revoked';revision:number;sequence:number};
export type SourceFact={factKey:string;skuKey:string;attribute:string;value:string;unit:string;factText:string;validFrom:string;validUntil:string|null;dynamic:boolean};
export type FactSourceBatch={requestKey:string;expectedSourceRevision:number;expectedSequence:number;documentRef:string;declaredDocumentSha256:string;observedAt:string;facts:SourceFact[];revokeKeys:string[]};
const fail=(code:string,message:string):never=>{throw new HttpError(409,code,message);};
function text(value:unknown,max:number,empty=false){
  if(typeof value!=='string'||value.length>max||(!empty&&!value.trim())||/[\u0000-\u001f]/.test(value))return fail('PRODUCT_SOURCE_INVALID','来源记录为空、超长或含不支持的控制字符');
  return value.trim();
}
function date(value:unknown){if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))return fail('PRODUCT_SOURCE_INVALID','来源时间无效');return new Date(value).toISOString();}

export function normalizeFactSourceBatch(grant:FactSourceGrant,batch:FactSourceBatch,now=Date.now()){
  if(grant.status!=='active'||Date.parse(grant.expiresAt)<=now)return fail('PRODUCT_SOURCE_INACTIVE','商品资料来源已撤销或过期，未更新商品事实');
  if(grant.revision!==batch.expectedSourceRevision)return fail('PRODUCT_SOURCE_CHANGED','来源授权版本已变化，请重新读取后同步');
  if(!Number.isSafeInteger(batch.expectedSequence)||batch.expectedSequence<0||!Array.isArray(batch.facts)||!Array.isArray(batch.revokeKeys)||batch.facts.length>100||batch.revokeKeys.length>100||!batch.facts.length&&!batch.revokeKeys.length)
    return fail('PRODUCT_SOURCE_INVALID','每次同步最多100条事实及100条撤销记录，不支持空批次或静默截断');
  const observedAt=date(batch.observedAt);
  if(Date.parse(observedAt)>now+60000)return fail('PRODUCT_SOURCE_INVALID','来源观察时间不能在未来');
  const documentRef=text(batch.documentRef,180),declaredDocumentSha256=text(batch.declaredDocumentSha256,64);
  if(!/^[a-f0-9]{64}$/.test(declaredDocumentSha256))return fail('PRODUCT_SOURCE_INVALID','来源声明的文档摘要格式无效');
  const facts=batch.facts.map(fact=>{
    const normalized={factKey:text(fact.factKey,120),skuKey:text(fact.skuKey,120,true),attribute:text(fact.attribute,100),value:text(fact.value,400),unit:text(fact.unit,40,true),factText:text(fact.factText,400),validFrom:date(fact.validFrom),validUntil:fact.validUntil===null?null:date(fact.validUntil),dynamic:fact.dynamic};
    if(!grant.allowedSkuKeys.includes(normalized.skuKey)||!grant.allowedAttributes.includes(normalized.attribute))return fail('PRODUCT_SOURCE_SCOPE','事实SKU或属性不在管理员授权范围内');
    const safetyAttribute=normalized.attribute.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_./-]/g,' ');
    if(typeof normalized.dynamic!=='boolean'||((normalized.dynamic||requiresDatedProductEvidence(safetyAttribute+' '+normalized.value+' '+normalized.unit+' '+normalized.factText))&&(!normalized.dynamic||!normalized.validUntil)))return fail('PRODUCT_SOURCE_DYNAMIC_EXPIRY','动态价格、库存等必须明确标注动态并给出截止时间');
    const validUntil=new Date(Math.min(Date.parse(normalized.validUntil??grant.expiresAt),Date.parse(grant.expiresAt))).toISOString();
    if(Date.parse(validUntil)<=Math.max(Date.parse(normalized.validFrom),now))return fail('PRODUCT_SOURCE_EXPIRED_FACT','不接纳已失效或有效区间为空的事实');
    return {...normalized,validUntil};
  }).sort((a,b)=>a.factKey.localeCompare(b.factKey,'en'));
  const revokeKeys=batch.revokeKeys.map(key=>text(key,120)).sort();
  const keys=[...facts.map(fact=>fact.factKey),...revokeKeys];
  if(new Set(keys).size!==keys.length)return fail('PRODUCT_SOURCE_DUPLICATE','一个来源事实不能在同批次重复更新或同时撤销');
  const normalized={expectedSourceRevision:batch.expectedSourceRevision,expectedSequence:batch.expectedSequence,documentRef,declaredDocumentSha256,observedAt,facts,revokeKeys};
  return {...normalized,payloadSha256:createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),sourceRef:grant.sourceRef+' / '+documentRef+' / declared-sha256:'+declaredDocumentSha256};
}
