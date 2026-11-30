import assert from 'node:assert/strict';
import {test} from 'node:test';
import {normalizeFactSourceBatch,type FactSourceGrant,type FactSourceBatch} from '../apps/server/src/infrastructure/product-fact-ingestion.ts';
const now=Date.parse('2026-11-27T00:00:00Z');
const grant:FactSourceGrant={id:'fixture',sourceKind:'catalog',sourceRef:'Authorized fixture catalog',allowedSkuKeys:['cup-500'],allowedAttributes:['capacity','price'],expiresAt:'2026-12-27T00:00:00Z',status:'active',revision:1,sequence:0};
const batch:FactSourceBatch={requestKey:'fixture',expectedSourceRevision:1,expectedSequence:0,documentRef:'catalog/7',declaredDocumentSha256:'a'.repeat(64),observedAt:'2026-11-26T00:00:00Z',facts:[{factKey:'capacity',skuKey:'cup-500',attribute:'capacity',value:'500',unit:'ml',factText:'容量500ml',validFrom:'2026-11-01T00:00:00Z',validUntil:null,dynamic:false}],revokeKeys:[]};
test('authorized structured intake keeps exact source words and limits static validity to the grant',()=>{
  const result=normalizeFactSourceBatch(grant,batch,now);
  assert.equal(result.facts[0].factText,batch.facts[0].factText);assert.equal(result.facts[0].validUntil,grant.expiresAt.replace('Z','.000Z'));
  assert.match(result.sourceRef,/declared-sha256:/);assert.match(result.payloadSha256,/^[a-f0-9]{64}$/);
  const reordered={...batch,facts:[{...batch.facts[0],factKey:'z'},{...batch.facts[0],factKey:'a'}]};
  assert.equal(normalizeFactSourceBatch(grant,reordered,now).payloadSha256,normalizeFactSourceBatch(grant,{...reordered,facts:[...reordered.facts].reverse()},now).payloadSha256);
});
test('unauthorized, expired, malformed and duplicate evidence is rejected rather than truncated',()=>{
  const rejects=(g:FactSourceGrant,b:FactSourceBatch,code:string)=>assert.throws(()=>normalizeFactSourceBatch(g,b,now),error=>(error as any).code===code);
  rejects({...grant,status:'revoked'},batch,'PRODUCT_SOURCE_INACTIVE');
  rejects({...grant,expiresAt:'2026-11-20T00:00:00Z'},batch,'PRODUCT_SOURCE_INACTIVE');
  rejects(grant,{...batch,expectedSourceRevision:2},'PRODUCT_SOURCE_CHANGED');
  rejects(grant,{...batch,facts:[]},'PRODUCT_SOURCE_INVALID');
  rejects(grant,{...batch,facts:Array.from({length:101},(_,i)=>({...batch.facts[0],factKey:String(i)}))},'PRODUCT_SOURCE_INVALID');
  rejects(grant,{...batch,facts:[{...batch.facts[0],skuKey:'other'}]},'PRODUCT_SOURCE_SCOPE');
  rejects(grant,{...batch,facts:[{...batch.facts[0],attribute:'medical-claim'}]},'PRODUCT_SOURCE_SCOPE');
  rejects(grant,{...batch,observedAt:'2027-01-01T00:00:00Z'},'PRODUCT_SOURCE_INVALID');
  rejects(grant,{...batch,facts:[...batch.facts,...batch.facts]},'PRODUCT_SOURCE_DUPLICATE');
  rejects(grant,{...batch,revokeKeys:['capacity']},'PRODUCT_SOURCE_DUPLICATE');
  rejects(grant,{...batch,facts:[{...batch.facts[0],factText:'\u0000'}]},'PRODUCT_SOURCE_INVALID');
  rejects(grant,{...batch,facts:[{...batch.facts[0],validUntil:'2026-11-26T00:00:00Z'}]},'PRODUCT_SOURCE_EXPIRED_FACT');
});
test('split numeric price fields still require explicit dynamic expiry',()=>{
  const price={...batch.facts[0],attribute:'price',value:'9.9',unit:'',factText:'9.9'};
  for(const change of [{},{dynamic:true},{validUntil:'2026-12-01T00:00:00Z'}])assert.throws(()=>normalizeFactSourceBatch(grant,{...batch,facts:[{...price,...change}]},now),error=>(error as any).code==='PRODUCT_SOURCE_DYNAMIC_EXPIRY');
  const accepted=normalizeFactSourceBatch(grant,{...batch,facts:[{...price,dynamic:true,validUntil:'2026-11-28T00:00:00Z'}]},now);
  assert.equal(accepted.facts[0].validUntil,'2026-11-28T00:00:00.000Z');
  for(const attribute of ['retail_price','stockLevel','sale-price'])assert.throws(()=>normalizeFactSourceBatch({...grant,allowedAttributes:[attribute]},{...batch,facts:[{...price,attribute}]},now),error=>(error as any).code==='PRODUCT_SOURCE_DYNAMIC_EXPIRY');
});
