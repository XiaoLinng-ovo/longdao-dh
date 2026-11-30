import {describe,it,expect,vi,beforeEach} from 'vitest';
import {productFactSourcesApi} from './product-fact-sources-api';
const {request}=vi.hoisted(()=>({request:vi.fn().mockResolvedValue({})}));
vi.mock('./billing-api',()=>({billingRequest:request}));
beforeEach(()=>vi.clearAllMocks());
describe('authorized source request contracts',()=>{
  it('sends only writable grant fields with CAS and captured enterprise identity',async()=>{
    const source={id:'source',sourceKind:'catalog' as const,sourceRef:'Approved fixture',allowedSkuKeys:['white-500'],allowedAttributes:['capacity'],expiresAt:'2026-12-27T00:00:00Z',status:'active' as const,revision:3,sequence:7,workspaceId:'must-not-send'};
    await productFactSourcesApi.save('product/a',source,{userId:'u',workspaceId:'w'});
    const [path,body,method,options]=request.mock.calls[0];expect(path).toBe('products/product%2Fa/fact-sources/source');expect(method).toBe('PUT');
    expect(body.expectedRevision).toBe(3);expect(body.workspaceId).toBeUndefined();expect(body.sequence).toBeUndefined();expect(body.id).toBeUndefined();expect(options.identity.workspaceId).toBe('w');
  });
  it('does not replace an import request key, source revision or source sequence on retry',async()=>{
    const batch={requestKey:'frozen',expectedSourceRevision:3,expectedSequence:7,facts:[],revokeKeys:['old']};
    await productFactSourcesApi.ingest('product','source',batch,{userId:'u',workspaceId:'w'});
    expect(request).toHaveBeenCalledWith('products/product/fact-sources/source/ingestions',batch,'POST',{identity:{userId:'u',workspaceId:'w'},timeoutMs:30000});
  });
});
