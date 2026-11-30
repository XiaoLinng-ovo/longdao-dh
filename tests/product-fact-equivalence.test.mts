import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalFactAttribute,canonicalFactValue } from '../apps/server/src/infrastructure/product-fact-equivalence.ts';
import { buildProductFactPack } from '../apps/server/src/infrastructure/product-fact-pack.ts';
const record=(extra={})=>({id:'a',workspaceId:'w',productId:'p',skuKey:'',attribute:'capacity',value:'500',unit:'ml',factText:'容量500ml',sourceKind:'catalog' as const,sourceRef:'authorized-fixture',observedAt:'2026-11-01T00:00:00Z',validFrom:'2026-11-01T00:00:00Z',validUntil:null,dynamic:false,status:'verified' as const,revision:1,...extra});
const pack=(records:any[],skuKey='')=>buildProductFactPack({workspaceId:'w',productId:'p',skuKey,brief:{name:'杯',facts:['容量500ml'],appearance:'白色',prohibitedClaims:'',imageAssetIds:[],revision:'fixture'},records,now:new Date('2026-11-27T00:00:00Z')});
test('strict unit normalization recognizes exact decimal equivalence without float rounding',()=>{
  for(const [attribute,a,au,b,bu] of [['capacity','500','ml','0.5','L'],['容量','500','毫升','0.5','升'],['weight','1000','g','1','kg'],['长度','10','毫米','1','cm'],['net-weight','0.001','kg','1','克'],['height','0.000001','m','0.001','mm']])
    assert.equal(canonicalFactValue(attribute,a,au),canonicalFactValue(attribute,b,bu));
  assert.equal(canonicalFactAttribute(' 容量 '),'capacity');assert.equal(canonicalFactAttribute('净重'),'net-weight');assert.notEqual(canonicalFactAttribute('净重'),canonicalFactAttribute('重量'));
});
test('ambiguous counts, bundles, ranges, prices and wrong dimensions never gain equivalence',()=>{
  for(const key of ['__proto__','constructor','toString']){
    assert.equal(canonicalFactAttribute(key),key.toLowerCase());
    assert.equal(typeof canonicalFactValue(key,'1',key),'string');
  }
  for(const [a,u,b,v,attribute] of [['500ml','','0.5','l','capacity'],['500','g','0.5','l','capacity'],['1','斤','500','g','weight'],['约500','ml','0.5','l','capacity'],['450-500','ml','0.5','l','capacity'],['500x2','ml','1','l','capacity'],['0.0000001','l','0.0001','ml','capacity'],['19','USD','19','CNY','price'],['1','kg','1000','g','brand']])
    assert.notEqual(canonicalFactValue(attribute,a,u),canonicalFactValue(attribute,b,v));
});
test('equivalent evidence retains original wording and provenance; true disagreements remain blocked',()=>{
  const first=record(),second=record({id:'b',attribute:'容量',value:'0.5',unit:'L'});
  const equivalent=pack([first,second]);assert.equal(equivalent.status,'available');assert.equal(equivalent.facts[0].sources.length,2);assert.equal(equivalent.facts[0].sources[1].value,'0.5');assert.equal(equivalent.facts[0].sources[1].unit,'L');
  assert.equal(pack([first,record({id:'b',attribute:'容积',value:'0.6',unit:'L'})]).status,'conflict');
  assert.equal(pack([first,{...second,status:'conflict'}]).status,'conflict');
});
test('attribute aliases do not bypass SKU, workspace or validity scope',()=>{
  const first=record(),sku=record({id:'b',skuKey:'large',attribute:'容量',value:'1',unit:'L',factText:'大号容量1L'});
  assert.equal(pack([first,sku]).status,'available');assert.equal(pack([first,sku],'large').status,'insufficient');
  for(const extra of [{workspaceId:'other'},{productId:'other'},{validUntil:'2026-11-20T00:00:00Z'},{validFrom:'2026-12-01T00:00:00Z'},{status:'revoked'}])
    assert.equal(pack([first,record({id:'b',attribute:'容量',value:'1',unit:'L',...extra})]).status,'available');
  const candidate=pack([first,record({id:'b',attribute:'容量',value:'1',unit:'L',status:'candidate'})]);assert.equal(candidate.status,'available');assert.equal(candidate.facts[0].sources.length,1);
});
