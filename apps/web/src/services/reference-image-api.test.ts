import {afterEach,expect,it,vi} from 'vitest';
import {referenceImageApi,OptimizationApiError} from './reference-image-api';
import {setRequestIdentity} from './request-identity';
const a={userId:'user-a',workspaceId:'company-a'};
const reply=(data:unknown,error:unknown=null,status=200)=>new Response(JSON.stringify({data,error}),{status,headers:{'content-type':'application/json'}});
afterEach(()=>{setRequestIdentity(undefined);vi.unstubAllGlobals();});
it('binds image preparation and editing to the current user and enterprise',async()=>{
  setRequestIdentity(a);
  const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(reply({assetId:'image',sourceVersion:'v1'}));vi.stubGlobal('fetch',fetch);
  const signal=new AbortController().signal;
  await referenceImageApi.prepareMainImage('product','v1',signal);
  const init=fetch.mock.calls[0][1]!;
  expect(new Headers(init.headers).get('X-Expected-User-ID')).toBe(a.userId);
  expect(new Headers(init.headers).get('X-Expected-Workspace-ID')).toBe(a.workspaceId);
  expect(init.credentials).toBe('include');expect(init.signal).toBe(signal);
  expect(JSON.parse(init.body as string)).toEqual({expectedVersion:'v1'});
});
it.each(['user','workspace','away-and-back','logout'])('discards late image results after %s changes',async change=>{
  setRequestIdentity(a);let complete!:(r:Response)=>void;
  const fetch=vi.fn<typeof globalThis.fetch>(()=>new Promise(resolve=>{complete=resolve;}));vi.stubGlobal('fetch',fetch);
  const pending=referenceImageApi.send('conversation',{requestId:'request',action:'edit',text:'remove background'});
  if(change==='workspace')setRequestIdentity({...a,workspaceId:'company-b'});
  else if(change==='logout')setRequestIdentity(null);
  else {setRequestIdentity({...a,userId:'user-b'});if(change==='away-and-back')setRequestIdentity(a);}
  complete(reply({id:'old-account-result',messages:[]}));
  await expect(pending).rejects.toThrow('登录账号或企业已变化');
});
it('refuses to send after logout and preserves typed upstream errors',async()=>{
  const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(reply(null,{code:'MODEL_UNAVAILABLE',message:'模型不可用'},503));vi.stubGlobal('fetch',fetch);
  setRequestIdentity(null);await expect(referenceImageApi.create()).rejects.toThrow('登录账号或企业已变化');expect(fetch).not.toHaveBeenCalled();
  setRequestIdentity(a);await expect(referenceImageApi.create()).rejects.toMatchObject({name:'Error',code:'MODEL_UNAVAILABLE',message:'模型不可用'} satisfies Partial<OptimizationApiError>);
});
it('propagates cancellation without converting it to a successful image',async()=>{
  setRequestIdentity(a);const abort=new AbortController();abort.abort();
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new DOMException('Aborted','AbortError')));
  await expect(referenceImageApi.prepareMainImage('product','v1',abort.signal)).rejects.toMatchObject({name:'AbortError'});
});

