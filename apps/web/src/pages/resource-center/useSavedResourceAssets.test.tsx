import {act,renderHook,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {useGlobalStore} from '../../app/providers/global-store';
import {useSavedResourceAssets} from './useSavedResourceAssets';
describe('batched saved asset lookup',()=>{
  beforeEach(()=>{useGlobalStore.setState({currentWorkspace:{id:'ws1',name:'One'}});});
  afterEach(()=>vi.unstubAllGlobals());
  it('deduplicates IDs, chunks at 100 and never fetches once per card',async()=>{
    const fetcher=vi.fn().mockImplementation(async(_url:string,input:RequestInit)=>({ok:true,json:async()=>({data:{savedAssetIds:JSON.parse(input.body as string).ids}})}));vi.stubGlobal('fetch',fetcher);
    const ids=Array.from({length:205},(_,i)=>'asset-'+i),{result,rerender}=renderHook(({ids})=>useSavedResourceAssets(ids),{initialProps:{ids:[...ids,...ids]}});
    await waitFor(()=>expect(result.current.size).toBe(205));expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls.map(call=>JSON.parse(call[1].body).ids.length)).toEqual([100,100,5]);
    rerender({ids:[...ids].reverse()});expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('aborts an old workspace lookup and ignores delayed results',async()=>{
    let resolve!:(value:unknown)=>void;const fetcher=vi.fn().mockImplementationOnce(()=>new Promise(done=>{resolve=done;})).mockResolvedValue({ok:true,json:async()=>({data:{savedAssetIds:[]}})});vi.stubGlobal('fetch',fetcher);
    const {result}=renderHook(()=>useSavedResourceAssets(['asset']));const signal=fetcher.mock.calls[0][1].signal as AbortSignal;
    act(()=>useGlobalStore.getState().setCurrentWorkspace({id:'ws2',name:'Two'}));expect(signal.aborted).toBe(true);
    await act(async()=>resolve({ok:true,json:async()=>({data:{savedAssetIds:['asset']}})}));expect(result.current.size).toBe(0);
  });
  it('leaves saving available when status lookup fails and skips empty sets',async()=>{
    const fetcher=vi.fn().mockResolvedValue({ok:false});vi.stubGlobal('fetch',fetcher);
    const {result,rerender}=renderHook(({ids})=>useSavedResourceAssets(ids),{initialProps:{ids:[] as string[]}});expect(fetcher).not.toHaveBeenCalled();
    rerender({ids:['a']});await waitFor(()=>expect(fetcher).toHaveBeenCalledOnce());expect(result.current.size).toBe(0);
  });
});
