import {afterEach,describe,expect,it,vi} from 'vitest';
import {saveAssetToResourceCenter} from './asset-resource-api';
afterEach(()=>vi.unstubAllGlobals());
describe('resource save receipt',()=>{
  it('requires a real index receipt instead of accepting HTTP 200',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>({data:{id:'a'}})}));
    await expect(saveAssetToResourceCenter('a')).rejects.toThrow('未收到');
  });
  it('forwards cancellation and accepts a confirmed archive',async()=>{
    const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({data:{resourceCenter:{saved:true,itemId:'r'}}})});vi.stubGlobal('fetch',fetcher);
    const abort=new AbortController();await saveAssetToResourceCenter('a',' Image ',abort.signal);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/assets/a/resource-center'),expect.objectContaining({signal:abort.signal,body:JSON.stringify({title:'Image'})}));
  });
});
