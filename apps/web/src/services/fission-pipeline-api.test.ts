import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./api-config', () => ({ apiBaseUrl: 'https://platform.example' }));

import { originalFissionApi } from './fission-pipeline-api';
import {setRequestIdentity} from './request-identity';

describe('originalFissionApi recreation sessions', () => {
  afterEach(() => {vi.unstubAllGlobals();setRequestIdentity(undefined);});
  it('binds private brief requests to identity and discards responses arriving after an account switch',async()=>{
    setRequestIdentity({userId:'user-a',workspaceId:'company-a'});
    let resolve!: (value:Response)=>void;
    const fetchImpl=vi.fn(()=>new Promise<Response>(done=>{resolve=done;}));vi.stubGlobal('fetch',fetchImpl);
    const pending=originalFissionApi.request('fission-batches/batch/items/item/product-brief','PUT',{});
    expect(fetchImpl).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({headers:expect.objectContaining({'X-Expected-User-ID':'user-a','X-Expected-Workspace-ID':'company-a'})}));
    setRequestIdentity({userId:'user-b',workspaceId:'company-a'});
    resolve(new Response(JSON.stringify({data:{name:'private-a'}})));
    await expect(pending).rejects.toThrow('登录账号或企业已变化');
  });

  it('serializes an empty session payload as JSON rather than a bodyless POST', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { id: 'session-1' }, error: null })));
    vi.stubGlobal('fetch', fetchImpl);

    await expect(originalFissionApi.request('recreation-sessions', 'POST', {})).resolves.toEqual({ id: 'session-1' });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith('https://platform.example/api/v1/recreation-sessions', expect.objectContaining({
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }));
  });
});
