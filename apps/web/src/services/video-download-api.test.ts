import { describe, expect, it, vi } from 'vitest';
import { createVideoDownloadApi } from './video-download-api';
const response=(data:unknown,ok=true)=>({ok,json:async()=>ok?{data}:{error:{message:String(data)}}}) as Response;
describe('video download API upload boundary',()=>{
 it('explicitly resumes the existing scoped batch without creating another',async()=>{
  const fetcher=vi.fn().mockResolvedValue(response({id:'batch-a',pausedAt:null}));
  await createVideoDownloadApi('',fetcher).resume('batch-a');
  expect(fetcher).toHaveBeenCalledWith('/api/v1/video-downloads/batch-a/resume',expect.objectContaining({method:'POST',credentials:'include'}));
 });
 it('loads history through the scoped authenticated API',async()=>{
  const fetcher=vi.fn().mockResolvedValue(response([{id:'history-a',total:2,failed:1}]));
  expect(await createVideoDownloadApi('',fetcher).history()).toEqual([{id:'history-a',total:2,failed:1}]);
  expect(fetcher.mock.calls[0][0]).toBe('/api/v1/video-downloads/history');
  expect(fetcher.mock.calls[0][1]).toMatchObject({credentials:'include'});
 });
 it('opens the dedicated browser and resumes only the current batch after login',async()=>{
  const fetcher=vi.fn().mockResolvedValue(response({id:'batch-a',ready:false}));const api=createVideoDownloadApi('',fetcher);
  await api.openBrowserLogin('batch-a');await api.continueAfterBrowserLogin('batch-a');
  expect(fetcher.mock.calls[0][0]).toBe('/api/v1/video-downloads/batch-a/browser-login');
  expect(fetcher.mock.calls[1][0]).toBe('/api/v1/video-downloads/batch-a/browser-login/continue');
  expect(fetcher.mock.calls[0][1]).toMatchObject({method:'POST'});expect(fetcher.mock.calls[1][1]).toMatchObject({method:'POST'});
 });
 it('restarts the browser download agent for the existing batch',async()=>{
  const fetcher=vi.fn().mockResolvedValue(response({id:'batch-a',ready:false}));const api=createVideoDownloadApi('',fetcher);
  await api.startBrowserAgent('batch-a');
  expect(fetcher.mock.calls[0][0]).toBe('/api/v1/video-downloads/batch-a/browser-agent/start');
  expect(fetcher.mock.calls[0][1]).toMatchObject({method:'POST'});
 });
 it('supplies a trimmed direct URL to the existing job, retaining its batch identity',async()=>{const fetcher=vi.fn().mockResolvedValue(response({id:'batch-a',ready:false}));const api=createVideoDownloadApi('',fetcher);await api.supplyUrl('batch-a','job-a',' https://media.example/video.mp4 ');expect(fetcher.mock.calls[0][0]).toBe('/api/v1/video-downloads/batch-a/jobs/job-a/download-url');expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({url:'https://media.example/video.mp4'});});
 it('uploads actual file to signed storage before completing the associated job',async()=>{const fetcher=vi.fn().mockResolvedValueOnce(response({url:'https://storage.example/upload',token:'lease-a'})).mockResolvedValueOnce(response(null)).mockResolvedValueOnce(response({id:'batch-a',ready:true}));const api=createVideoDownloadApi('http://localhost:4000',fetcher);const file=new File(['video'],'test.mp4');expect(await api.upload('batch-a','job-a',file)).toMatchObject({ready:true});expect(fetcher.mock.calls[1]).toEqual(['https://storage.example/upload',{method:'PUT',headers:{'Content-Type':'video/mp4'},body:file}]);expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({token:'lease-a'});});
 it('marks failed transfers with the same fencing token and surfaces validator error',async()=>{const fetcher=vi.fn().mockResolvedValueOnce(response({url:'https://storage.example/upload',token:'lease-b'})).mockResolvedValueOnce(response(null)).mockResolvedValueOnce(response('视频损坏',false)).mockResolvedValueOnce(response({}));await expect(createVideoDownloadApi('',fetcher).upload('batch','job',new File(['bad'],'bad.mp4'))).rejects.toThrow('视频损坏');expect(fetcher.mock.calls[3][0]).toContain('/upload-failed');expect(JSON.parse(fetcher.mock.calls[3][1].body)).toEqual({token:'lease-b'});});
 it('rejects empty files before requesting upload ownership',async()=>{const fetcher=vi.fn();await expect(createVideoDownloadApi('',fetcher).upload('batch','job',new File([],'empty.mp4'))).rejects.toThrow('250MB');expect(fetcher).not.toHaveBeenCalled();});
});
