import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';

test('provider progress is forwarded verbatim, missing values stay unknown', async () => {
  const values: Array<number|null> = [];
  const stages: string[] = [];
  let saved = false;
  let poll = 0;
  const mp4 = Buffer.alloc(128); mp4.write('ftyp',4);
  const server = createServer((req,res) => {
    req.resume();
    if (req.url?.endsWith('/content')) { res.end(mp4); return; }
    if (req.method === 'POST') { res.end(JSON.stringify({id:'real-job',status:'queued'})); return; }
    poll++;
    res.end(JSON.stringify({id:'real-job',status:poll===4?'completed':'in_progress',
      ...(poll===1?{progress:27}:poll===2?{progress:140}:poll===4?{progress:100}:{})}));
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  try {
    await generateOriginalClip({config:{configId:'fixture',baseUrl:'http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1',apiKey:'fixture',model:'fixture-video',size:'720x1280',durationSeconds:5},
      prompt:'A new product video',reference:Buffer.from('image'),seconds:4,pollIntervalMs:1,
      onSubmitted:async()=>{saved=true;},onProviderProgress:async value=>{values.push(value);},
      onStage:async stage=>{if(stage!=='提交视频镜头')assert.equal(saved,true,'save the paid job before publishing its state');stages.push(stage);}});
    assert.deepEqual(values,[null,27,null,null,100]);
    assert.deepEqual(stages,['提交视频镜头','上游任务排队中','上游视频生成中','视频镜头已生成，准备下载','下载已生成视频']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

test('a stopped task aborts before submission when its stage callback rejects', async () => {
  let requests=0;
  const server=createServer((req,res)=>{requests++;req.resume();res.end('{}');});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    await assert.rejects(()=>generateOriginalClip({config:{configId:'fixture',baseUrl:'http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1',apiKey:'fixture',model:'fixture-video',size:'720x1280',durationSeconds:5},
      prompt:'Product video',reference:Buffer.from('image'),seconds:4,onSubmitted:async()=>assert.fail('must not submit'),
      onStage:async()=>{throw new Error('task stopped');}}),/task stopped/);
    assert.equal(requests,0);
  } finally { server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve())); }
});

