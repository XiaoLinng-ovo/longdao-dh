import {afterEach,expect,it,vi} from 'vitest';
import {captureRequestIdentity,setRequestIdentity} from './request-identity';
import {billingRequest} from './billing-api';
import {createFissionBatchClient} from './fission-batch-api';
afterEach(()=>{setRequestIdentity(undefined);vi.unstubAllGlobals();});
const a={userId:'user-a',workspaceId:'company-a'},b={userId:'user-b',workspaceId:'company-a'};
it('invalidates in-flight responses even when the identity switches away and back',()=>{
  setRequestIdentity(a);const pending=captureRequestIdentity(a);
  setRequestIdentity(b);setRequestIdentity(a);
  expect(()=>pending.assertCurrent()).toThrow('登录账号或企业已变化');
});
it('rejects old bound clients before submitting and ignores late successful responses',async()=>{
  setRequestIdentity(a);const client=createFissionBatchClient(a);
  let complete!:(r:Response)=>void;
  const fetch=vi.fn<typeof globalThis.fetch>(()=>new Promise<Response>(resolve=>{complete=resolve;}));vi.stubGlobal('fetch',fetch);
  const pending=billingRequest('fission-batches',{sourceIds:['s'],requestKey:'r'});
  expect(new Headers(fetch.mock.calls[0][1]?.headers).get('x-expected-user-id')).toBe('user-a');
  setRequestIdentity(b);
  complete(new Response(JSON.stringify({data:{id:'old'},error:null}),{headers:{'content-type':'application/json'}}));
  await expect(pending).rejects.toThrow('登录账号或企业已变化');
  expect(()=>client.create(['s'],'r')).toThrow('登录账号或企业已变化');
  expect(fetch).toHaveBeenCalledTimes(1);
});
