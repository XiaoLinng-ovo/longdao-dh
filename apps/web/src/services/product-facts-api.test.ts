import { describe,it,expect,vi } from 'vitest';
import { productFactsApi } from './product-facts-api';
const {request}=vi.hoisted(()=>({request:vi.fn().mockResolvedValue({})}));
vi.mock('./billing-api',()=>({billingRequest:request}));
describe('商品事实请求契约',()=>{
  it('仅传递可写字段及CAS版本，不回传企业归属等只读数据',async()=>{
    const fact={id:'fact',workspaceId:'read-only',productId:'read-only',revision:4,skuKey:'sku',attribute:'capacity',value:'500',unit:'ml',factText:'容量500ml',sourceKind:'catalog' as const,sourceRef:'目录1',observedAt:'2026-11-01T00:00:00Z',validFrom:'2026-11-01T00:00:00Z',validUntil:null,dynamic:false,status:'verified' as const};
    await productFactsApi.save('product',fact,{userId:'u',workspaceId:'w'});const [path,body,method,options]=request.mock.calls[0];
    expect(path).toBe('products/product/fact-records/fact');expect(method).toBe('PUT');expect(body.expectedRevision).toBe(4);expect(body.workspaceId).toBeUndefined();expect(body.productId).toBeUndefined();expect(body.revision).toBeUndefined();expect(options.identity.workspaceId).toBe('w');
  });
});
