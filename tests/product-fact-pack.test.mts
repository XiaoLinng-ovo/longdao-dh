import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildProductFactPack,requireProductFactPack,type ProductFactRecord } from '../apps/server/src/infrastructure/product-fact-pack.ts';
import { originalPrompt } from '../apps/server/src/infrastructure/original-plan.ts';
const brief={name:'杯子',appearance:'白色',facts:['容量500ml'],prohibitedClaims:'',imageAssetIds:[],revision:'confirmed-brief-1'};
const fact:ProductFactRecord={id:'fact',workspaceId:'workspace',productId:'product',skuKey:'',attribute:'capacity',value:'500',unit:'ml',factText:'容量500ml',
  sourceKind:'catalog',sourceRef:'authorized-catalog',observedAt:'2026-11-01T00:00:00Z',validFrom:'2026-11-01T00:00:00Z',validUntil:null,dynamic:false,status:'verified',revision:1};
const pack=(records:ProductFactRecord[],skuKey?:string)=>buildProductFactPack({workspaceId:'workspace',productId:'product',brief,records,skuKey,now:new Date('2026-11-27T00:00:00Z')});
test('fact pack separates explicit operator confirmation from source-backed verification',()=>{
  const fallback=pack([]);assert.equal(fallback.facts[0].status,'operator-confirmed');
  assert.equal(fallback.facts[0].source?.independentlyVerified,false);
  const known=pack([fact]);requireProductFactPack(known);assert.equal(known.facts[0].sources[0].recordId,'fact');
  assert.equal(known.facts[0].status,'verified');assert.notEqual(fallback.fingerprint,known.fingerprint);
});
test('fact pack rejects expired, revoked, unverified and conflicting applicable evidence without selecting a convenient value',()=>{
  for(const record of [{...fact,validUntil:'2026-11-26T00:00:00Z'},{...fact,status:'revoked' as const},{...fact,status:'candidate' as const},
    {...fact,dynamic:true,validUntil:null}])assert.throws(()=>requireProductFactPack(pack([record])),{code:'PRODUCT_FACT_INSUFFICIENT'});
  assert.throws(()=>requireProductFactPack(pack([fact,{...fact,id:'second',value:'800'}])),{code:'PRODUCT_FACT_CONFLICT'});
  assert.throws(()=>requireProductFactPack(pack([{...fact,status:'conflict'}])),{code:'PRODUCT_FACT_CONFLICT'});
});
test('SKU-specific evidence supersedes only its generic attribute, never another tenant, product or SKU',()=>{
  const specific={...fact,id:'sku',skuKey:'white-500',value:'500'};
  const result=pack([{...fact,value:'800'},specific],'white-500');requireProductFactPack(result);
  assert.equal(result.facts[0].sources.length,1);assert.equal(result.facts[0].sources[0].recordId,'sku');
  assert.equal(pack([{...fact,workspaceId:'other'}]).facts[0].status,'operator-confirmed');
  assert.equal(pack([{...fact,productId:'other'}]).facts[0].status,'operator-confirmed');
  assert.equal(pack([specific],'other-sku').facts[0].status,'insufficient');
  assert.equal(pack([specific]).facts[0].status,'insufficient');
  assert.throws(()=>requireProductFactPack(pack([fact,{...specific,value:'800',factText:'容量800ml'}],'white-500')),{code:'PRODUCT_FACT_INSUFFICIENT'},'an overridden generic fact must not reappear as operator-confirmed');
});
test('dynamic claims cannot inherit indefinite operator confirmation or a falsely static record',()=>{
  for(const text of ['到手价19元','库存充足','限时包邮','$19','19.99元','优惠券','free gift']) {
    const build=(records:ProductFactRecord[])=>buildProductFactPack({workspaceId:'workspace',productId:'product',brief:{...brief,facts:[text]},records,now:new Date('2026-11-27T00:00:00Z')});
    assert.throws(()=>requireProductFactPack(build([])),{code:'PRODUCT_FACT_INSUFFICIENT'});
    assert.throws(()=>requireProductFactPack(build([{...fact,factText:text}])),{code:'PRODUCT_FACT_INSUFFICIENT'});
    requireProductFactPack(build([{...fact,factText:text,dynamic:true,validUntil:'2026-11-28T00:00:00Z'}]));
  }
});
test('new original prompt retains fact provenance separately from source claims',()=>{
  const productFactPack=pack([fact]);
  const prompt=originalPrompt('storyboard',{productBrief:brief,productFactPack,creativeMethod:{hookPattern:'展示',pacing:'自然',demonstration:'实物',conversion:'了解',reusableTechniques:['特写'],avoidCopying:['原台词']},durationSeconds:5});
  assert.deepEqual(JSON.parse(prompt.userPrompt).productFactPack,productFactPack);
});
