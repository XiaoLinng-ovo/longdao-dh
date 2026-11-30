import { beforeEach,afterEach,it,expect,vi } from 'vitest';
import { outputCandidateDiagnosticsApi } from './output-candidate-diagnostics-api';
import { setRequestIdentity } from './request-identity';
const id='12345678-1234-1234-1234-123456789012';
beforeEach(()=>{setRequestIdentity({userId:'u',workspaceId:'a'});document.cookie='ld_csrf=fixture';});
afterEach(()=>{vi.unstubAllGlobals();setRequestIdentity(undefined);});
it('binary preview is explicit POST with identity, CSRF and bounded streamed video',async()=>{
  const fetch=vi.fn(async(_url,options)=>{expect(options.method).toBe('POST');expect(options.credentials).toBe('include');expect(options.headers.get('x-expected-workspace-id')).toBe('a');expect(options.headers.get('x-csrf-token')).toBe('fixture');expect(JSON.parse(options.body)).toEqual({purpose:'quality-diagnosis'});return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'video/mp4'}});});
  vi.stubGlobal('fetch',fetch);const result=await outputCandidateDiagnosticsApi.preview(id);expect(result.size).toBe(3);expect(result.type).toBe('video/mp4');expect(fetch).toHaveBeenCalledOnce();
});
it('rejected or wrong content never becomes playable and invalid IDs never request',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(Response.json({error:{code:'FORBIDDEN',message:'无权限'}},{status:403})).mockResolvedValueOnce(new Response('html',{headers:{'content-type':'text/html'}}));vi.stubGlobal('fetch',fetch);
  await expect(outputCandidateDiagnosticsApi.preview(id)).rejects.toThrow('无权限');await expect(outputCandidateDiagnosticsApi.preview(id)).rejects.toThrow('候选预览格式无效');await expect(outputCandidateDiagnosticsApi.preview('../id')).rejects.toThrow('候选编号无效');expect(fetch).toHaveBeenCalledTimes(2);
});
it('identity changing during binary response discards the old workspace data',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>{setRequestIdentity({userId:'u',workspaceId:'b'});return new Response(new Uint8Array([1]),{headers:{'content-type':'video/mp4'}});}));
  await expect(outputCandidateDiagnosticsApi.preview(id)).rejects.toThrow('登录账号或企业已变化');
});
