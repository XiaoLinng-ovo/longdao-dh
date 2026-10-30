import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { generateOriginalClip } from '../apps/server/src/infrastructure/ai-providers/video.ts';

test('provider progress is forwarded verbatim, missing values stay unknown', async () => {
  const values: Array<number|null> = [];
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
      onSubmitted:async()=>undefined,onProviderProgress:async value=>{values.push(value);}});
    assert.deepEqual(values,[null,27,null,null,100]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

